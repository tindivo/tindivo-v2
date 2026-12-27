-- ============================================================================
-- 0313 — un «soltar» viejo no vale en otro viaje
-- ============================================================================
--
-- PROBLEMA. Un «soltar» que el teléfono dio por fallido puede llegar tarde. La 0306 lo compara con lo que el
-- motorizado veía (`expectedHeadingAt` contra `orders.heading_at`), pero quedaban dos huecos:
--   · Traspaso A→B→A: `apply_order_transfer` (0130) cambiaba de motorizado sin tocar `heading_at`. El «soltar» que A
--     tocó en su primer viaje valía en el segundo, y le quitaba el pedido.
--   · Entregas: `driver_courier_step` (0235) no comparaba nada. Si soltó y volvió a aceptar, el «soltar» viejo (o un
--     «no se pudo», que la cancela) entraba.
--
-- ARREGLO.
--   · `apply_order_transfer` renueva `heading_at` al cambiar de motorizado. Es lo que ya significa: cuándo empezó el viaje
--     de quien lo lleva. Un pedido recogido no se traspasa (0119, 0134), así que ahí no cambia. Lo leen
--     `GET /driver/orders/{id}` y «Tiempos del pedido» de la app del motorizado; ninguna métrica, aviso ni plazo.
--   · `driver_courier_step` recibe `p_expected_accepted_at`, opcional: si la entrega sigue viva y `accepted_at` es otro,
--     responde `courier_invalid_transition` y no escribe nada.
--
-- COMPATIBILIDAD. Sin el parámetro nuevo, `driver_courier_step` hace lo mismo que antes: la API anterior y una app abierta
-- desde antes siguen igual. Va ANTES que la API nueva.
--
-- No toca nada de lo que hacen la 0302 a la 0311. Los cuerpos son los de la 0130 y la 0235 con lo marcado como «0313».
-- Idempotente. Rollback: supabase/rollbacks/0313_a_stale_release_does_not_fit_another_trip.rollback.sql
-- ============================================================================

-- ── 1 · El traspaso empieza un viaje nuevo ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.apply_order_transfer(
  p_req public.order_transfer_requests,
  p_final public.transfer_request_status
) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
declare
  v_transferred boolean := false;
  v_limit int;
  v_used int;
  v_incoming int;
  v_reason text;
begin
  if p_final = 'accepted' then
    -- Aceptar explícito mueve el pedido SIN comprobar capacidad: hay una persona
    -- decidiendo, y esa persona sabe lo que lleva encima. La salvaguarda existe
    -- para el camino que se recorre solo.
    -- 0313: empieza el viaje de otro.
    update public.orders set driver_id = p_req.to_driver_id, heading_at = now() where id = p_req.order_id;
    v_transferred := true;

  elsif p_final = 'expired' then
    select coalesce((value ->> 'maxOccupancySlotsPerDriver')::int, 3)
      into v_limit
      from public.app_settings
     where key = 'assignment_rules';
    v_limit := coalesce(v_limit, 3);

    -- Se BLOQUEAN las filas del solicitante antes de contarlas: sin esto, dos
    -- expiraciones simultáneas podrían leer la misma mochila medio vacía y
    -- meterle dos pedidos. `perform ... for update` y no `select sum(...) for
    -- update` porque Postgres no admite FOR UPDATE junto a un agregado.
    perform 1 from public.orders
      where driver_id = p_req.to_driver_id
        and status in ('heading_to_restaurant', 'waiting_at_restaurant', 'picked_up')
      for update;

    select coalesce(sum(occupancy_slots), 0) into v_used
      from public.orders
     where driver_id = p_req.to_driver_id
       and status in ('heading_to_restaurant', 'waiting_at_restaurant', 'picked_up');

    select coalesce(occupancy_slots, 1) into v_incoming
      from public.orders where id = p_req.order_id;

    if v_used + coalesce(v_incoming, 1) <= v_limit then
      -- 0313: empieza el viaje de otro.
      update public.orders set driver_id = p_req.to_driver_id, heading_at = now() where id = p_req.order_id;
      v_transferred := true;
    else
      -- Sin hueco: la solicitud caduca igual, pero el pedido se queda con su
      -- dueño. Ni se cancela ni se suelta.
      v_reason := 'requester_no_capacity';
    end if;
  end if;

  update public.order_transfer_requests
     set status = p_final, resolved_at = now()
   where id = p_req.id;

  update public.order_transfer_requests
     set status = 'invalidated', resolved_at = now()
   where order_id = p_req.order_id and status = 'pending' and id <> p_req.id;

  insert into public.domain_events (aggregate_type, aggregate_id, event_type, payload)
  values ('order', p_req.order_id, 'TransferResolved', jsonb_build_object(
    'requestId', p_req.id, 'resolution', p_final,
    'fromDriverId', p_req.from_driver_id, 'toDriverId', p_req.to_driver_id,
    'transferred', v_transferred, 'reason', v_reason));

  insert into public.order_event_log (order_id, event_type, actor_role, actor_user_id, data)
  values (p_req.order_id,
          case when p_final = 'expired' then 'order.transfer_expired' else 'order.transfer_accepted' end,
          'driver', null,
          jsonb_build_object('requestId', p_req.id,
            'fromDriverId', p_req.from_driver_id, 'toDriverId', p_req.to_driver_id,
            'transferred', v_transferred, 'reason', v_reason));

  return v_transferred;
end;
$function$;

revoke all on function public.apply_order_transfer(
  public.order_transfer_requests, public.transfer_request_status) from public, anon, authenticated;
grant execute on function public.apply_order_transfer(
  public.order_transfer_requests, public.transfer_request_status) to service_role;

-- ── 2 · Un paso de Entregas dice qué viaje veía ─────────────────────────────
-- Otra firma: sin quitar la anterior quedarían dos y PostgREST no sabría cuál llamar (PGRST203).
drop function if exists public.driver_courier_step(
  uuid, uuid, text, text, public.courier_cancel_reason);

create or replace function public.driver_courier_step(
  p_courier_order_id uuid,
  p_actor_user_id uuid,
  p_step text,
  p_payment_method text default null,
  p_cancel_reason public.courier_cancel_reason default null,
  p_expected_accepted_at timestamptz default null
) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  v_driver_id uuid;
  v_row public.courier_orders;
  v_max_active int;
  v_active_count int;
begin
  select id into v_driver_id from public.drivers where user_id = p_actor_user_id;
  if v_driver_id is null then
    raise exception 'courier_driver_not_found' using errcode = 'P0001';
  end if;

  if p_step = 'accept' then
    -- Serializa los «Aceptar» del MISMO motorizado: sin esto, dos toques
    -- simultáneos cuentan 1 activa cada uno y los dos pasan el tope.
    perform pg_advisory_xact_lock(hashtext('courier_driver:' || v_driver_id::text));

    select * into v_row from public.courier_orders where id = p_courier_order_id for update;
    if v_row.id is null then
      raise exception 'courier_not_found' using errcode = 'P0001';
    end if;
    -- Idempotente: ya es mía y sigue viva.
    if v_row.driver_id = v_driver_id and v_row.status not in ('delivered', 'cancelled') then
      return jsonb_build_object('id', v_row.id, 'status', v_row.status);
    end if;

    select coalesce((value ->> 'maxActivePerDriver')::int, 2) into v_max_active
      from public.app_settings where key = 'courier';
    select count(*) into v_active_count
      from public.courier_orders
      where driver_id = v_driver_id and status not in ('requested', 'delivered', 'cancelled');
    if v_active_count >= coalesce(v_max_active, 2) then
      raise exception 'courier_driver_full' using errcode = 'P0001';
    end if;

    perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'accept');

  elsif p_step in ('pick_up', 'deliver', 'fail', 'release') then
    select * into v_row from public.courier_orders
      where id = p_courier_order_id for update;
    -- «Soltar» repetido tras perder la respuesta: la entrega ya volvió a la
    -- cola y ya no es de nadie. Se devuelve su estado en vez de un error, igual
    -- que los demás pasos repetidos (auditoría de Codex).
    if p_step = 'release' and v_row.id is not null
       and v_row.status = 'requested' and v_row.driver_id is null then
      return jsonb_build_object('id', v_row.id, 'status', v_row.status);
    end if;
    if v_row.id is null or v_row.driver_id is distinct from v_driver_id then
      -- Una entrega ajena o inexistente se ve igual: no se filtra cuál es cuál.
      raise exception 'courier_not_found' using errcode = 'P0001';
    end if;
    -- 0313: la soltó y la volvió a aceptar después de tocar esto. Una ya cerrada contesta como siempre.
    if p_expected_accepted_at is not null
       and v_row.status not in ('delivered', 'cancelled')
       and v_row.accepted_at is distinct from p_expected_accepted_at then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;

    if p_step = 'pick_up' then
      if v_row.status in ('picked_up', 'heading_to_dropoff', 'delivered') then
        return jsonb_build_object('id', v_row.id, 'status', v_row.status);
      end if;
      if v_row.status = 'cancelled' then
        raise exception 'courier_invalid_transition' using errcode = 'P0001';
      end if;
      if v_row.status = 'accepted' then
        perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'depart');
      end if;
      if v_row.status in ('accepted', 'heading_to_pickup') then
        perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'arrive');
      end if;
      if v_row.payer = 'origin' and v_row.transport_collected_at is null then
        if p_payment_method is null or p_payment_method not in ('cash', 'yape') then
          raise exception 'courier_payment_method_required' using errcode = 'P0001';
        end if;
        perform public.advance_courier_order(
          p_courier_order_id, p_actor_user_id, 'collect_transport', null, p_payment_method);
      end if;
      perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'pick_up');

    elsif p_step = 'deliver' then
      if v_row.status = 'delivered' then
        return jsonb_build_object('id', v_row.id, 'status', v_row.status);
      end if;
      if v_row.status not in ('picked_up', 'heading_to_dropoff') then
        raise exception 'courier_invalid_transition' using errcode = 'P0001';
      end if;
      if v_row.status = 'picked_up' then
        perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'depart_dropoff');
      end if;
      if v_row.payer = 'destination' and v_row.transport_collected_at is null then
        if p_payment_method is null or p_payment_method not in ('cash', 'yape') then
          raise exception 'courier_payment_method_required' using errcode = 'P0001';
        end if;
        perform public.advance_courier_order(
          p_courier_order_id, p_actor_user_id, 'collect_transport', null, p_payment_method);
      end if;
      perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'deliver');

    elsif p_step = 'fail' then
      if v_row.status = 'cancelled' then
        return jsonb_build_object('id', v_row.id, 'status', v_row.status);
      end if;
      if p_cancel_reason is null or p_cancel_reason not in ('not_ready', 'unreachable', 'other') then
        raise exception 'courier_cancel_reason_required' using errcode = 'P0001';
      end if;
      perform public.advance_courier_order(
        p_courier_order_id, p_actor_user_id, 'cancel', p_cancel_reason);

    else -- release
      if v_row.transport_collected_at is not null then
        raise exception 'courier_release_after_collect' using errcode = 'P0001';
      end if;
      perform public.advance_courier_order(p_courier_order_id, p_actor_user_id, 'release');
      select * into v_row from public.courier_orders where id = p_courier_order_id;
      return jsonb_build_object('id', v_row.id, 'status', v_row.status);
    end if;

  else
    raise exception 'courier_unknown_step' using errcode = 'P0001';
  end if;

  select * into v_row from public.courier_orders where id = p_courier_order_id;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status);
end;
$$;

revoke execute on function public.driver_courier_step(
  uuid, uuid, text, text, public.courier_cancel_reason, timestamptz
) from public, anon, authenticated;
grant execute on function public.driver_courier_step(
  uuid, uuid, text, text, public.courier_cancel_reason, timestamptz
) to service_role;
