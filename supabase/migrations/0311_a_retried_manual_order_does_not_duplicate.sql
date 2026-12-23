-- ============================================================================
-- 0311 — un pedido manual reintentado no se duplica
-- ============================================================================
--
-- PROBLEMA. El panel del negocio manda una `Idempotency-Key` al crear un pedido manual y la
-- conserva si se corta la red, pero `POST /business/orders` no la leía: si el pedido entró y
-- se perdió la respuesta, el reintento de la cajera creaba OTRO. Reproducido en local: cinco
-- envíos con la misma clave, cinco pedidos.
--
-- ARREGLO. `create_manual_order_idempotently` registra la clave en `creation_idempotency`
-- (0250) y crea el pedido en la MISMA transacción, con las mismas reglas que
-- `create_order_idempotently` (0251):
--   · clave nueva → crea el pedido con `create_business_manual_order` y guarda la respuesta;
--   · misma clave, mismo cuerpo → devuelve esa respuesta y no ejecuta nada;
--   · misma clave, otro cuerpo → `IK409`;
--   · misma clave de un pedido ya CANCELADO → `IK409`: repetir la respuesta diría «creado»
--     cuando no hay ningún pedido vivo (si lo están cancelando en ese momento, espera a ver cómo queda);
--   · si la creación se rechaza, se revierte todo, clave incluida.
--
-- POR QUÉ UNA FUNCIÓN APARTE y no otro `p_scope` de `create_order_idempotently`: esa función
-- es la que crea los pedidos de los clientes y además escribe en la tabla antigua
-- `idempotency_keys`, que este canal nunca usó. Así no se redefine.
--
-- DINERO. No cambia ningún importe ni regla: `create_business_manual_order` (0267) no se toca.
--
-- DESPLIEGUE. Solo añade: la API anterior sigue llamando a `create_business_manual_order`.
-- Va ANTES que la API nueva. La purga de la 0252 ya cubre estas claves (7 días).
--
-- Idempotente. Rollback: supabase/rollbacks/0311_a_retried_manual_order_does_not_duplicate.rollback.sql
-- ============================================================================

-- CAX-A-004 (Codex, versión final): el ALTER necesita la tabla para él solo y, mientras espera, deja en
-- cola a todas las creaciones de pedidos. Se pide aquí con un límite de 5 s: si no entra, falla
-- (55P03), no cambia nada y se repite el push, que sigue desde este archivo.
do $lock$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '5s', true);
  lock table public.creation_idempotency in access exclusive mode;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$lock$;

alter table public.creation_idempotency
  drop constraint if exists creation_idempotency_scope_check;
alter table public.creation_idempotency
  add constraint creation_idempotency_scope_check
  check (scope in ('create_order', 'create_courier_order', 'create_manual_order'));

comment on table public.creation_idempotency is
  'Idempotencia de la CREACION de pedidos (restaurantes, Entregas y manuales de la cajera). PK (user_id, scope, key): la clave es del usuario. Se escribe dentro de create_order_idempotently y create_manual_order_idempotently, en la misma transaccion que el pedido. RLS ACTIVADA y SIN POLICIES a proposito: solo la tocan las funciones SECURITY DEFINER y el API con service_role. No anadir policies: guarda cuerpos de respuesta ya emitidos.';

create or replace function public.create_manual_order_idempotently(
  p_business_user_id uuid,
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
  v_status public.order_status;
  v_data jsonb;
begin
  if p_business_user_id is null or p_key is null or p_request_hash is null or p_args is null then
    raise exception 'idempotency_invalid_request' using errcode = 'P0001';
  end if;

  -- Misma reclamación en bucle que la 0251: si otra llamada con esta clave está en vuelo, el
  -- INSERT espera a que confirme o revierta. Una fila vencida y sin purgar no vale: se borra
  -- y se vuelve a reclamar.
  loop
    v_tries := v_tries + 1;
    if v_tries > 5 then
      raise exception 'idempotency_contention' using errcode = 'P0001';
    end if;

    insert into public.creation_idempotency (user_id, scope, key, request_hash)
    values (p_business_user_id, 'create_manual_order', p_key, p_request_hash)
    on conflict (user_id, scope, key) do nothing;
    get diagnostics v_claimed = row_count;
    exit when v_claimed = 1;

    select request_hash, response, resource_id, expires_at into v_existing
      from public.creation_idempotency
      where user_id = p_business_user_id and scope = 'create_manual_order' and key = p_key
      for update;
    if found then
      if v_existing.expires_at < now() then
        delete from public.creation_idempotency
          where user_id = p_business_user_id and scope = 'create_manual_order' and key = p_key
            and expires_at < now();
      else
        if v_existing.request_hash <> p_request_hash then
          raise exception 'idempotency_conflict' using errcode = 'IK409';
        end if;
        -- FOR SHARE (CAX-A-002): si alguien está cancelando ese pedido, espera y decide con lo que quedó.
        select status into v_status from public.orders
          where id = v_existing.resource_id
          for share;
        if v_status = 'cancelled' then
          raise exception 'idempotency_conflict' using errcode = 'IK409';
        end if;
        return jsonb_build_object('replayed', true, 'data', v_existing.response);
      end if;
    end if;
  end loop;

  -- El dueño sale de `p_business_user_id`, nunca de `p_args`. `p_prep_time_minutes` ausente
  -- pasa como NULL, que la función resuelve a 20, su valor por defecto.
  v_data := public.create_business_manual_order(
    p_business_user_id := p_business_user_id,
    p_delivery_method := (p_args ->> 'p_delivery_method')::public.delivery_method,
    p_payment_intent := (p_args ->> 'p_payment_intent')::public.payment_intent,
    p_total_amount := (p_args ->> 'p_total_amount')::numeric,
    p_customer_name := p_args ->> 'p_customer_name',
    p_customer_phone := p_args ->> 'p_customer_phone',
    p_prep_time_minutes := (p_args ->> 'p_prep_time_minutes')::integer,
    p_delivery_reference := p_args ->> 'p_delivery_reference',
    p_client_pays_with := (p_args ->> 'p_client_pays_with')::numeric,
    p_yape_amount := (p_args ->> 'p_yape_amount')::numeric,
    p_cash_amount := (p_args ->> 'p_cash_amount')::numeric,
    p_delivery_distance_band := (p_args ->> 'p_delivery_distance_band')::public.distance_band,
    p_address_directory_id := (p_args ->> 'p_address_directory_id')::uuid
  );

  update public.creation_idempotency
    set response = v_data,
        resource_id = nullif(v_data ->> 'id', '')::uuid
    where user_id = p_business_user_id and scope = 'create_manual_order' and key = p_key;

  return jsonb_build_object('replayed', false, 'data', v_data);
end;
$$;

comment on function public.create_manual_order_idempotently(uuid, uuid, text, jsonb) is
  'Crea un pedido manual de la cajera y registra su clave de idempotencia (user_id, create_manual_order, key) en la misma transaccion. Reintento con la misma clave = misma respuesta, sin segundo pedido. IK409 = misma clave con otro payload, o de un pedido ya cancelado. Solo service_role.';

-- Los default privileges de Supabase dejan EXECUTE a anon y authenticated.
revoke all on function public.create_manual_order_idempotently(uuid, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_manual_order_idempotently(uuid, uuid, text, jsonb)
  to service_role;

do $check$
declare
  v_fn regprocedure := 'public.create_manual_order_idempotently(uuid, uuid, text, jsonb)'::regprocedure;
begin
  if has_function_privilege('anon', v_fn, 'execute')
     or has_function_privilege('authenticated', v_fn, 'execute') then
    raise exception '0311: create_manual_order_idempotently se puede ejecutar con una sesión de usuario';
  end if;
  if not has_function_privilege('service_role', v_fn, 'execute') then
    raise exception '0311: service_role no puede ejecutar create_manual_order_idempotently';
  end if;
end
$check$;
