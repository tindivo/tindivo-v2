-- ============================================================================
-- 0316 — un pedido solo nace con el total que el cliente confirmó
-- ============================================================================
--
-- PROBLEMA (C1C-002, Codex, versión final). La app cotiza, enseña el total y crea. Entre la última cotización y la
-- creación puede cambiar un precio, el envío o una promoción: el pedido nacía con otro total, sin que nadie lo hubiera
-- confirmado.
--
-- ARREGLO. `create_order_idempotently` lee `p_args ->> 'expected_total'`, el total que el cliente vio. Después de crear, y
-- en la misma transacción, lo compara con el que quedó guardado. Si no es el mismo, más caro O MÁS BARATO, falla con
-- P0001 `total_changed` (`detail = 'total_changed:<total de ahora>'`) y no queda nada: ni pedido, ni eventos, ni
-- promoción reservada, ni clave gastada. Sin el campo (la web y las apps de hoy), todo sigue igual.
--
-- POR QUÉ DESPUÉS DE CREAR Y NO ANTES. Solo `create_customer_order` sabe el total: la promoción se decide al reservarla.
-- Compararlo antes sería calcularlo dos veces y dejar un hueco entre los dos cálculos. Así tampoco se redefine esa función.
--
-- LA CLAVE VA PRIMERO. Repetir la clave de un pedido que ya nació lo devuelve antes de mirar ningún total.
--
-- LAS TARIFAS, EN CÉNTIMOS COMPLETOS. `app_settings.delivery_bands` es el único importe del total que no está en una
-- columna `numeric(10,2)`. Con 1.005, `orders.delivery_fee` guarda 1.01, pero la función sigue sumando 1.005: el vuelto
-- salía con un céntimo de más, y con 2.004 un pago exacto de 32.00 no cubría 32.004. La tarifa guardada pasa a ser la que
-- ya se cobra; el panel ya no admite más de dos decimales. Una que no es un número se deja como está.
--
-- La firma, la ACL y el resto del cuerpo no cambian (copia literal de la 0281). `create_courier_order` no se mira.
--
-- ORDEN: antes que la API que manda el campo. Al revés no falla nada, pero el total no se comprueba.
-- Idempotente. Rollback: supabase/rollbacks/0316_an_order_is_born_only_at_the_confirmed_total.rollback.sql
-- ============================================================================

create or replace function public.create_order_idempotently(
  p_user_id uuid,
  p_scope text,
  p_key uuid,
  p_request_hash text,
  p_args jsonb
) returns jsonb
  language plpgsql security definer set search_path = ''
as $$
declare
  v_claimed int;
  v_tries int := 0;
  v_existing record;
  v_data jsonb;
  v_platform text := nullif(p_args ->> 'client_platform', '');
  v_expected numeric := (p_args ->> 'expected_total')::numeric;
  v_total numeric;
begin
  if p_user_id is null or p_key is null or p_request_hash is null or p_args is null then
    raise exception 'idempotency_invalid_request' using errcode = 'P0001';
  end if;
  if p_scope is null or p_scope not in ('create_order', 'create_courier_order') then
    raise exception 'idempotency_invalid_scope' using errcode = 'P0001';
  end if;
  -- 0281: la plataforma que la API leyó de `X-Tindivo-Platform`; sin cabecera, NULL.
  if v_platform is not null and v_platform not in ('ios', 'android', 'web') then
    raise exception 'invalid_client_platform' using errcode = 'P0001';
  end if;

  -- La clave solo crea pedidos DE SU DUEÑO.
  if (p_args ->> 'p_customer_user_id') is distinct from p_user_id::text then
    raise exception 'idempotency_user_mismatch' using errcode = '42501';
  end if;

  -- Reclamación en BUCLE: reclamar → si existe, leer CON bloqueo → si desapareció
  -- (la purga la borró entre medias) o está vencida, volver a reclamar. Un
  -- segundo INSERT a pelo, sin ON CONFLICT, daba 23505 (500) cuando dos
  -- llamadas entraban a la vez por esa rama tras una purga.
  loop
    v_tries := v_tries + 1;
    if v_tries > 5 then
      raise exception 'idempotency_contention' using errcode = 'P0001';
    end if;

    insert into public.creation_idempotency (user_id, scope, key, request_hash)
    values (p_user_id, p_scope, p_key, p_request_hash)
    on conflict (user_id, scope, key) do nothing;
    get diagnostics v_claimed = row_count;
    exit when v_claimed = 1;

    -- FOR UPDATE (no SHARE: dos llamadas con un SHARE cada una y ninguna pudiendo
    -- tomar el bloqueo exclusivo para borrar la vencida se interbloquean): si la
    -- purga está borrando esta fila, espera a que confirme y entonces `found` es
    -- falso; si otra llamada la está creando, ya confirmó (el INSERT de arriba
    -- esperó por ella).
    select request_hash, response, expires_at into v_existing
      from public.creation_idempotency
      where user_id = p_user_id and scope = p_scope and key = p_key
      for update;
    if found then
      if v_existing.expires_at < now() then
        -- Vencida pero aún sin purgar: no vale como replay (su respuesta
        -- puede ser el `{}` de una purga a medias). Se borra y se reclama de nuevo.
        delete from public.creation_idempotency
          where user_id = p_user_id and scope = p_scope and key = p_key
            and expires_at < now();
      else
        if v_existing.request_hash <> p_request_hash then
          raise exception 'idempotency_conflict' using errcode = 'IK409';
        end if;
        return jsonb_build_object('replayed', true, 'data', v_existing.response);
      end if;
    end if;
  end loop;

  -- 0281: `orders.client_platform` toma este valor como DEFAULT al insertar el pedido. Solo
  -- dura lo que esta transacción y se apaga en cuanto se crea: no lo hereda nada más.
  perform set_config('tindivo.client_platform', coalesce(v_platform, ''), true);

  if p_scope = 'create_order' then
    v_data := public.create_customer_order(
      p_business_id := (p_args ->> 'p_business_id')::uuid,
      p_customer_user_id := p_user_id,
      p_delivery_method := (p_args ->> 'p_delivery_method')::public.delivery_method,
      p_payment_intent := (p_args ->> 'p_payment_intent')::public.payment_intent,
      p_customer_name := p_args ->> 'p_customer_name',
      p_customer_phone := p_args ->> 'p_customer_phone',
      p_items := p_args -> 'p_items',
      p_delivery_address := p_args ->> 'p_delivery_address',
      p_delivery_reference := p_args ->> 'p_delivery_reference',
      p_delivery_lat := (p_args ->> 'p_delivery_lat')::numeric,
      p_delivery_lng := (p_args ->> 'p_delivery_lng')::numeric,
      p_source := coalesce((p_args ->> 'p_source')::public.order_source, 'customer_pwa'::public.order_source),
      p_client_pays_with := (p_args ->> 'p_client_pays_with')::numeric,
      p_customer_gps_lat := (p_args ->> 'p_customer_gps_lat')::double precision,
      p_customer_gps_lng := (p_args ->> 'p_customer_gps_lng')::double precision,
      p_customer_gps_accuracy_m := (p_args ->> 'p_customer_gps_accuracy_m')::double precision,
      p_customer_gps_distance_to_center_km := (p_args ->> 'p_customer_gps_distance_to_center_km')::numeric,
      p_customer_gps_method := p_args ->> 'p_customer_gps_method',
      p_customer_notes := p_args ->> 'p_customer_notes',
      p_delivery_accuracy_m := (p_args ->> 'p_delivery_accuracy_m')::integer,
      p_delivery_confirmed_at := (p_args ->> 'p_delivery_confirmed_at')::timestamptz,
      p_pickup_timing := p_args ->> 'p_pickup_timing'
    );

    -- 0316: se compara lo que quedó guardado, no otro cálculo. El error deshace el pedido, la promoción reservada y la
    -- clave reclamada arriba.
    if v_expected is not null then
      select o.order_amount + o.delivery_fee into v_total
        from public.orders o where o.id = (v_data ->> 'id')::uuid;
      if v_total is distinct from v_expected then
        raise exception 'total_changed'
          using errcode = 'P0001', detail = 'total_changed:' || to_char(v_total, 'FM999999990.00');
      end if;
    end if;
  else
    v_data := public.create_courier_order(
      p_customer_user_id := p_user_id,
      p_requester_name := p_args ->> 'p_requester_name',
      p_requester_phone := p_args ->> 'p_requester_phone',
      p_directory_business_id := (p_args ->> 'p_directory_business_id')::uuid,
      p_origin_name := p_args ->> 'p_origin_name',
      p_origin_phone := p_args ->> 'p_origin_phone',
      p_origin_lat := (p_args ->> 'p_origin_lat')::numeric,
      p_origin_lng := (p_args ->> 'p_origin_lng')::numeric,
      p_origin_reference_text := p_args ->> 'p_origin_reference_text',
      p_destination_name := p_args ->> 'p_destination_name',
      p_destination_phone := p_args ->> 'p_destination_phone',
      p_destination_lat := (p_args ->> 'p_destination_lat')::numeric,
      p_destination_lng := (p_args ->> 'p_destination_lng')::numeric,
      p_destination_reference_text := p_args ->> 'p_destination_reference_text',
      p_item_description := p_args ->> 'p_item_description',
      p_is_fragile := (p_args ->> 'p_is_fragile')::boolean,
      p_ready_in_min := (p_args ->> 'p_ready_in_min')::int,
      p_payer := (p_args ->> 'p_payer')::public.courier_payer,
      p_weight_confirmed := (p_args ->> 'p_weight_confirmed')::boolean,
      p_prepaid_confirmed := (p_args ->> 'p_prepaid_confirmed')::boolean,
      p_utm_source := p_args ->> 'p_utm_source',
      p_driver_note := p_args ->> 'p_driver_note'
    );
  end if;

  perform set_config('tindivo.client_platform', '', true);

  update public.creation_idempotency
    set response = v_data,
        resource_id = nullif(v_data ->> 'id', '')::uuid
    where user_id = p_user_id and scope = p_scope and key = p_key;

  -- COMPATIBILIDAD DE DESPLIEGUE Y DE ROLLBACK. La API anterior solo conoce
  -- `idempotency_keys`: si un reintento de una creación hecha por la API NUEVA
  -- llegara a la VIEJA (rollback del despliegue), duplicaría el pedido. Se deja
  -- también allí la fila `completed`, en la misma transacción. Si la API anterior
  -- había dejado la clave `reserved` (misma persona, mismo payload), se COMPLETA:
  -- con un `do nothing` seguiría `reserved` y tras un rollback daría 409 para
  -- siempre. Una fila de otro usuario o de otro payload no se toca (la PK de esa
  -- tabla no lleva usuario).
  -- ORDEN DE BLOQUEO: siempre `creation_idempotency` primero y `idempotency_keys`
  -- después, igual que `prune_creation_idempotency` (0252); así no hay ciclo.
  -- Se retira cuando ya no pueda volver atrás ninguna API anterior (24 h de TTL).
  insert into public.idempotency_keys
    (key, scope, user_id, request_hash, status, response_status, response_body)
  values
    (p_key, p_scope, p_user_id, p_request_hash, 'completed', 201,
     jsonb_build_object('data', v_data))
  on conflict (key, scope) do update
    set status = 'completed',
        response_status = 201,
        response_body = excluded.response_body,
        expires_at = now() + interval '24 hours'
    where public.idempotency_keys.user_id = excluded.user_id
      and public.idempotency_keys.request_hash = excluded.request_hash
      and public.idempotency_keys.status = 'reserved';

  return jsonb_build_object('replayed', false, 'data', v_data);
end;
$$;

-- CREATE OR REPLACE con la misma firma conserva la ACL; se rehace igual que en la 0251 (DB-3).
revoke execute on function public.create_order_idempotently(uuid, text, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_order_idempotently(uuid, text, uuid, text, jsonb)
  to service_role;

update public.app_settings s
   set value = s.value || t.exactas
  from (select jsonb_object_agg(b.key, round((b.value #>> '{}')::numeric, 2)) as exactas
          from public.app_settings a,
               jsonb_each(case when jsonb_typeof(a.value) = 'object' then a.value else '{}' end) b
         where a.key = 'delivery_bands' and b.key in ('near', 'far')
           and pg_input_is_valid(b.value #>> '{}', 'numeric') and b.value #>> '{}' !~* 'nan|inf') t
 -- Sin ningún número que redondear, `exactas` es NULL: no hay nada que cambiar.
 where s.key = 'delivery_bands' and t.exactas is not null and s.value is distinct from s.value || t.exactas;

do $check$
declare
  v_fn regprocedure := 'public.create_order_idempotently(uuid, text, uuid, text, jsonb)'::regprocedure;
begin
  if has_function_privilege('anon', v_fn, 'execute')
     or has_function_privilege('authenticated', v_fn, 'execute')
     or not has_function_privilege('service_role', v_fn, 'execute') then
    raise exception '0316: create_order_idempotently la ejecuta service_role y nadie más';
  end if;
end
$check$;
