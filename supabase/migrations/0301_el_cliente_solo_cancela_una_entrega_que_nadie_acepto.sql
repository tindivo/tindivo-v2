-- =============================================================================
-- 0301 · El cliente solo cancela una entrega que nadie ha aceptado
-- =============================================================================
-- Hallazgo A1 de la revisión del 2026-12-07. `advance_courier_order` (0232)
-- dejaba cancelar en cualquier estado no terminal, y la ruta del cliente
-- (`POST /customer/courier-orders/{id}/cancel`) la usa tal cual: el cliente
-- cancelaba una entrega ya aceptada, recogida o en camino, con el paquete en
-- la calle y el transporte ya cobrado.
--
-- Canon: `Docs/producto/entregas/capacidad.md` CUS-ENT-015 y CA-ENT-06: el
-- cliente cancela mientras nadie la aceptó (`requested`); si no, 409.
--
-- Cambio: la acción `cancel` con `p_cancel_reason = 'customer_cancelled'` (el
-- camino del cliente; ninguna otra ruta lo usa) aplica SIEMPRE la regla del
-- cliente, sea el actor también motorizado o no: solo el dueño de la fila
-- (`customer_user_id`) y solo con `status = 'requested'` sin motorizado (si no,
-- `courier_invalid_transition`, que la ruta mapea a 409); el evento queda con
-- `actor_role = 'customer'`. Lo que pueden hacer el motorizado y el admin, con
-- otras razones, NO cambia.
--
-- Solo `CREATE OR REPLACE` con la misma firma (no crea sobrecarga) y los mismos
-- permisos de 0233 (`service_role` únicamente; se repiten por si acaso).
-- Sin cambios de esquema: `pnpm db:types` no debe producir diferencias.
-- =============================================================================

create or replace function public.advance_courier_order(
  p_courier_order_id uuid,
  p_actor_user_id uuid,
  p_action text,
  p_cancel_reason public.courier_cancel_reason default null,
  p_payment_method text default null
) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  v_driver_id uuid;
  v_row public.courier_orders;
  v_updated boolean := false;
  v_is_customer boolean := false;
begin
  select id into v_driver_id from public.drivers where user_id = p_actor_user_id;
  -- La regla del cliente depende del CAMINO, no de la identidad: la ruta del cliente cancela
  -- siempre con `customer_cancelled` (el motorizado solo puede `not_ready`, `unreachable` u
  -- `other`, 0235). Así un usuario que es cliente Y motorizado no la esquiva.
  v_is_customer := p_action = 'cancel' and p_cancel_reason = 'customer_cancelled';

  if p_action = 'accept' then
    if v_driver_id is null then
      raise exception 'courier_driver_not_found' using errcode = 'P0001';
    end if;
    update public.courier_orders
      set status = 'accepted', driver_id = v_driver_id, accepted_at = now()
      where id = p_courier_order_id and status = 'requested' and driver_id is null
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_already_taken' using errcode = 'P0001';
    end if;

  elsif p_action = 'release' then
    update public.courier_orders
      set status = 'requested', driver_id = null, accepted_at = null
      where id = p_courier_order_id and driver_id = v_driver_id
        and status in ('accepted', 'heading_to_pickup', 'at_pickup')
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_cannot_release' using errcode = 'P0001';
    end if;

  elsif p_action = 'depart' then
    update public.courier_orders
      set status = 'heading_to_pickup', departed_at = now()
      where id = p_courier_order_id and driver_id = v_driver_id and status = 'accepted'
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;

  elsif p_action = 'arrive' then
    update public.courier_orders
      set status = 'at_pickup', arrived_at = now()
      where id = p_courier_order_id and driver_id = v_driver_id and status = 'heading_to_pickup'
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;

  elsif p_action = 'collect_transport' then
    update public.courier_orders
      set transport_collected_at = now(), payment_method = p_payment_method
      where id = p_courier_order_id and driver_id = v_driver_id
        and status in ('at_pickup', 'picked_up', 'heading_to_dropoff')
        and transport_collected_at is null
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;

  elsif p_action = 'pick_up' then
    select * into v_row from public.courier_orders
      where id = p_courier_order_id and driver_id = v_driver_id and status = 'at_pickup';
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;
    -- Guarda de cobro: si paga quien entrega, tiene que haber cobrado ANTES
    -- de soltar el punto A (patrón `pick_up` de `create_customer_order`).
    if v_row.payer = 'origin' and v_row.transport_collected_at is null then
      raise exception 'courier_transport_unpaid' using errcode = 'P0001';
    end if;
    update public.courier_orders set status = 'picked_up', picked_up_at = now()
      where id = p_courier_order_id
      returning * into v_row;

  elsif p_action = 'depart_dropoff' then
    update public.courier_orders
      set status = 'heading_to_dropoff', departed_dropoff_at = now()
      where id = p_courier_order_id and driver_id = v_driver_id and status = 'picked_up'
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;

  elsif p_action = 'deliver' then
    select * into v_row from public.courier_orders
      where id = p_courier_order_id and driver_id = v_driver_id and status = 'heading_to_dropoff';
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;
    -- Guarda de cobro: si paga quien recibe, tiene que cobrar ANTES de
    -- entregar (el artículo no cambia de manos hasta cobrar, DECISIONS).
    if v_row.payer = 'destination' and v_row.transport_collected_at is null then
      raise exception 'courier_transport_unpaid' using errcode = 'P0001';
    end if;
    update public.courier_orders set status = 'delivered', delivered_at = now()
      where id = p_courier_order_id
      returning * into v_row;

  elsif p_action = 'cancel' then
    if p_cancel_reason is null then
      raise exception 'courier_cancel_reason_required' using errcode = 'P0001';
    end if;
    update public.courier_orders
      set status = 'cancelled', cancelled_at = now(), cancel_reason = p_cancel_reason
      where id = p_courier_order_id
        and ((v_is_customer and customer_user_id = p_actor_user_id
              and status = 'requested' and driver_id is null)
          or (not v_is_customer and status not in ('delivered', 'cancelled')))
      returning * into v_row;
    if v_row.id is null then
      raise exception 'courier_invalid_transition' using errcode = 'P0001';
    end if;

  elsif p_action = 'report_problem' then
    -- No cambia estado: solo deja rastro (ej. "difícil de transportar").
    select * into v_row from public.courier_orders where id = p_courier_order_id;
    if v_row.id is null then
      raise exception 'courier_not_found' using errcode = 'P0002';
    end if;

  else
    raise exception 'courier_unknown_action' using errcode = 'P0001';
  end if;

  insert into public.courier_order_events (courier_order_id, event_type, actor_role, actor_user_id, data)
  values (
    p_courier_order_id,
    'courier.' || p_action,
    case when v_is_customer then 'customer'
         when v_driver_id is not null then 'driver'
         else 'system' end,
    p_actor_user_id,
    jsonb_build_object('cancelReason', p_cancel_reason, 'paymentMethod', p_payment_method)
  );

  return jsonb_build_object('id', v_row.id, 'status', v_row.status);
end;
$$;

revoke execute on function public.advance_courier_order(
  uuid, uuid, text, public.courier_cancel_reason, text
) from public, anon, authenticated;
grant execute on function public.advance_courier_order(
  uuid, uuid, text, public.courier_cancel_reason, text
) to service_role;
