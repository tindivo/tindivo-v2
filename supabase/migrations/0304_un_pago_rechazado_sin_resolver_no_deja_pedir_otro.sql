-- =============================================================================
-- 0304 · Un pago rechazado sin resolver no deja pedir otro.
--
-- PB-1, opción a (Jesús, 2026-12-19): la regla que la web del cliente aplicaba por su
-- cuenta (`apps/customer/lib/payment-block.ts`) pasa al servidor, para todas las apps.
-- Una cuenta con un pedido cancelado por el 2.º rechazo del comprobante
-- (`cancel_reason = 'proof_rejected_final'`) no crea otro pedido, en ningún negocio
-- ni con ningún método de pago, mientras:
--   (i)   no pasen `payment_block_window_hours` (24) desde la cancelación sin apelación;
--   (ii)  su apelación (`reports`, tipo `rejected_proof_disputed`) esté `pending` o `in_review`;
--   (iii) su apelación esté `approved` con `refund_status = 'pending'`.
-- Rechazo: P0001 `payment_block` (hint igual) con `detail = 'payment_block:<short_id>'`.
-- La API lo responde como 409 `conflict` con `reason: payment_blocked` y `blockingShortId`.
--
-- Qué hace: copia ENTERA `create_customer_order` desde 0283 (su última versión: ninguna
-- migración posterior la redefine) y añade ese rechazo, después del de cuenta bloqueada, y
-- el candado por cliente de D-1 (abajo). Firma, SECURITY DEFINER, `search_path = ''` y GRANT/REVOKE iguales a 0283.
-- La ventana es un parámetro operativo (invariante 10): se inserta si no existe.
--
-- D-1 (Fable, 2026-12-27) · DOS ENVÍOS A LA VEZ. La regla «un pedido activo por cliente y restaurante» (0105) era una
-- lectura sin candado. Ahora un `pg_advisory_xact_lock` por cliente la precede; la regla, sus estados y su rechazo no
-- cambian. Dura hasta el final de la transacción; dos clientes distintos no se esperan.
-- SIN INTERBLOQUEO: solo lo toma `create_customer_order`. Quien lo espera tiene, como mucho, la fila de su propia clave en
-- `creation_idempotency`, y quien lo tiene no pide la clave de otro. Los demás candados de la función (perfil FOR SHARE,
-- `app_settings` de la promo, claves foráneas) van después, en el orden de siempre, así que `advance_order`, pagar,
-- cancelar, Entregas, el cambio de celular y el borrado de la cuenta no ganan ninguna espera nueva.
--
-- Idempotente: CREATE OR REPLACE e insert con ON CONFLICT DO NOTHING.
-- Toca dinero/antifraude: revisión de Jesús (invariante 9) y Codex.
-- Rollback: supabase/rollbacks/0304_un_pago_rechazado_sin_resolver_no_deja_pedir_otro.rollback.sql
--
-- PREIMÁGENES (CAX-004, Codex lote A R1): antes de tocar `app_settings`, esta migración guarda
-- en `public.migration_preimages` si la clave ya existía y con qué valor, para que el rollback
-- deje la base como estaba y no como dice la semilla. La tabla la crea esta migración (la usan
-- también la 0305 y la 0307); no va en `app_settings` porque `GET /admin/settings` lista todas sus claves.
-- Sin políticas y sin permisos para nadie fuera de `postgres`: solo la leen las migraciones y
-- sus rollbacks. La captura usa ON CONFLICT DO NOTHING: re-ejecutar no pisa la preimagen.
-- Antes de capturar bloquea `app_settings` contra escrituras (CAX-A-005): bloquear la fila no sirve si
-- todavía no existe, y otra sesión podría crearla entre la captura y el cambio. Leer sigue pudiéndose.
-- Espera 10 s como mucho; si no entra, falla (55P03) sin cambiar nada y se repite el push.
-- =============================================================================

create table if not exists public.migration_preimages (
  migration text not null,
  item text not null,
  existed boolean not null,
  value jsonb,
  captured_at timestamptz not null default now(),
  primary key (migration, item)
);
alter table public.migration_preimages enable row level security;
revoke all on table public.migration_preimages from public, anon, authenticated, service_role;
comment on table public.migration_preimages is
  'Niega todo A PROPÓSITO (RLS sin policies, sin permisos fuera de postgres; precedente 0201). '
  'Guarda el valor previo de la configuración que cambia una migración (0304, 0305, 0307) para que su '
  'rollback lo restaure. Solo la leen y escriben las migraciones y sus rollbacks.';

do $lock$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '10s', true);
  lock table public.app_settings in share row exclusive mode;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$lock$;

insert into public.migration_preimages (migration, item, existed, value)
select '0304', 'app_settings.payment_block_window_hours', s.key is not null, s.value
  from (select 1) as uno
  left join public.app_settings s on s.key = 'payment_block_window_hours'
on conflict (migration, item) do nothing;

insert into public.app_settings (key, value)
values ('payment_block_window_hours', '24'::jsonb)
on conflict (key) do nothing;

CREATE OR REPLACE FUNCTION public.create_customer_order(p_business_id uuid, p_customer_user_id uuid, p_delivery_method delivery_method, p_payment_intent payment_intent, p_customer_name text, p_customer_phone text, p_items jsonb, p_delivery_address text, p_delivery_reference text, p_delivery_lat numeric DEFAULT NULL::numeric, p_delivery_lng numeric DEFAULT NULL::numeric, p_source order_source DEFAULT 'customer_pwa'::order_source, p_client_pays_with numeric DEFAULT NULL::numeric, p_customer_gps_lat double precision DEFAULT NULL::double precision, p_customer_gps_lng double precision DEFAULT NULL::double precision, p_customer_gps_accuracy_m double precision DEFAULT NULL::double precision, p_customer_gps_distance_to_center_km numeric DEFAULT NULL::numeric, p_customer_gps_method text DEFAULT NULL::text, p_customer_notes text DEFAULT NULL::text, p_delivery_accuracy_m integer DEFAULT NULL::integer, p_delivery_confirmed_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_pickup_timing text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  -- Promo de lanzamiento «envío gratis» (0187)
  v_promo jsonb;
  v_promo_code text;
  v_promo_active boolean;
  v_promo_max int;
  v_promo_taken int;
  v_prior_delivered int;
  v_had_history boolean;
  v_verified_phone text;
  v_customer_phone text;
  v_phone_verified_at timestamptz;
  v_redemption_id uuid;
  v_promo_applied boolean := false;
  v_fee_source text := 'system';
  -- Promo de envío gratis por plato (0227: calendario semanal; 0230: fecha de corte)
  v_item_promo_distinct int;
  v_item_promo_days smallint[];
  v_item_free_delivery_until date;
  v_order_id uuid;
  v_short_id text;
  v_order_number int;
  v_delivery_fee numeric;
  v_order_amount numeric := 0;
  v_menu_item record;
  v_business record;
  v_coi_id uuid;
  v_item jsonb;
  v_optid text;
  v_qty int;
  v_unit numeric;
  v_mods jsonb;
  v_opt record;
  v_group record;
  v_selection_count int;
  v_selection_min int;
  v_line_total numeric;
  v_mod jsonb;
  v_status public.order_status := 'pending_acceptance';
  v_requires_validation boolean := false;
  v_validation_reason text := null;
  v_threshold numeric;
  v_vthreshold numeric;
  v_location jsonb;
  v_risk_flags jsonb := '{}'::jsonb;
  v_bands jsonb;
  v_band public.distance_band;
  v_max_accuracy numeric := 150;

  -- Burst detection
  v_same_phone_window int;
  v_same_phone_threshold int;
  v_same_phone_count int;

  v_nearby_window int;
  v_nearby_radius_m numeric;
  v_nearby_threshold int;
  v_nearby_count int;

  v_high_ticket_amount numeric;
  v_high_ticket_threshold int;
  v_new_high_ticket_count int;
  v_night_start timestamptz;

  -- Spike detection
  v_recent_hour_count int;
  v_avg_hourly numeric;
  v_spike_days int;
  v_spike_multiplier numeric;
  v_spike_min int;

  -- Guard de pedido activo (instrumentación del bloqueo)
  v_active_id uuid;
  v_active_short_id text;
  v_active_status public.order_status;

  -- B.3: Umbrales de efectivo (R2, R3)
  v_max_bill numeric;
  v_max_change numeric;

  -- 0211: motivo detrás del guard de contraentrega (trusted | risk_blocked | no_history)
  v_contraentrega_decision text;

  -- 0220: cuándo dijo el cliente que pasa por su recojo, y el atajo booleano.
  v_pickup_timing text;
  v_pickup_now boolean := false;

  -- 0304 · PB-1: el pedido cancelado por el 2.º rechazo del comprobante que bloquea, y la ventana en horas.
  v_payment_block_short_id text;
  v_payment_block_hours numeric;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El pedido no tiene items' using errcode = 'P0001';
  end if;

  v_pickup_timing := case
    when p_delivery_method <> 'pickup' then null
    when p_pickup_timing in ('now', 'later') then p_pickup_timing
    else 'later'
  end;
  v_pickup_now := (v_pickup_timing = 'now');

  if p_payment_intent = 'pending_mixed' then
    raise exception 'El pago mixto no está disponible en el canal de cliente. Elige efectivo, Yape/Plin o prepago.'
      using errcode = 'P0001';
  end if;

  -- 0283 · En el canal del cliente un recojo solo se paga por prepago, «ahora» o
  -- «más tarde» (Jesús, 2026-10-29). Va antes de cualquier lectura o escritura:
  -- el rechazo no deja ningún pedido. El código es el contrato con la API (DB-16);
  -- el texto para el cliente lo pone ella. `orders_pickup_payment_chk` (0223)
  -- sigue de suelo, más estrecho.
  if p_delivery_method = 'pickup' and p_payment_intent is distinct from 'prepaid' then
    raise exception using errcode = 'P0001', message = 'pickup_requires_prepaid';
  end if;

  -- 0304 · D-1: un pedido a la vez por cliente. Sin esto, dos envíos simultáneos con claves distintas leían los dos que
  -- no había pedido activo y creaban dos. El segundo espera aquí a que el primero confirme o se deshaga, y la lectura de
  -- abajo, que es otra sentencia, ya lo ve. ORDEN: va después de la clave de idempotencia (la toma quien llama) y antes
  -- que cualquier otro candado de esta función. No tomarlo en ninguna otra función.
  perform pg_advisory_xact_lock(hashtextextended('create_customer_order:' || p_customer_user_id::text, 0));

  select o.id, o.short_id, o.status into v_active_id, v_active_short_id, v_active_status
  from public.orders o
  where o.customer_user_id = p_customer_user_id
    and o.business_id = p_business_id
    and o.status in (
      'validando', 'pending_acceptance', 'awaiting_payment', 'confirmed', 'preparing',
      'waiting_driver', 'heading_to_restaurant', 'waiting_at_restaurant', 'picked_up',
      'ready_for_pickup'
    )
  order by o.created_at desc
  limit 1;

  if v_active_short_id is not null then
    raise exception 'Ya tienes un pedido activo en este restaurante. Espera a que termine antes de hacer uno nuevo.'
      using errcode = 'P0001',
            detail = 'active_order_block:' || v_active_id::text || ':' || v_active_short_id
                     || ':' || v_active_status::text;
  end if;

  select * into v_business from public.businesses where id = p_business_id;
  if not found then raise exception 'Negocio no existe' using errcode = 'P0002'; end if;

  -- El número sellado vive en E.164; la operación y el antifraude usan 9 dígitos.
  select cp.phone, cp.phone_verified_at into v_customer_phone, v_phone_verified_at
  from public.customer_profiles cp where cp.user_id = p_customer_user_id for share;
  if v_phone_verified_at is null then
    raise exception 'Verifica tu número de WhatsApp antes de hacer un pedido.'
      using errcode = 'P0001';
  end if;
  v_customer_phone := regexp_replace(v_customer_phone, '^[+]51', '');
  if v_customer_phone is null or v_customer_phone !~ '^9[0-9]{8}$' then
    raise exception 'El número de WhatsApp verificado no es válido.' using errcode = 'P0001';
  end if;

  if public.customer_is_blocked(p_customer_user_id, v_customer_phone) then
    raise exception 'Por razones operativas, no podemos procesar tu pedido en este momento. Escribenos para regularizar.'
      using errcode = 'P0001';
  end if;

  -- 0304 · PB-1 (opción a, Jesús 2026-12-19): la regla de `apps/customer/lib/payment-block.ts` en el servidor.
  -- Un pedido de ESTA cuenta cancelado por el 2.º rechazo del comprobante (`proof_rejected_final`) bloquea pedir
  -- otro, en cualquier negocio y con cualquier método, mientras: (i) no hayan pasado `payment_block_window_hours`
  -- desde la cancelación y no haya apelación; (ii) la apelación esté `pending` o `in_review`; o (iii) esté
  -- `approved` con la devolución `pending`. Una apelación rechazada o con la devolución completada no bloquea.
  -- La apelación es la fila `rejected_proof_disputed` del pedido (una sola: `uidx_reports_order_appeal`, 0067).
  -- Un valor ilegible o negativo en app_settings no apaga el bloqueo: vale 24.
  select case when jsonb_typeof(s.value) = 'number' and (s.value #>> '{}')::numeric >= 0
              then (s.value #>> '{}')::numeric end
    into v_payment_block_hours
  from public.app_settings s where s.key = 'payment_block_window_hours';
  v_payment_block_hours := coalesce(v_payment_block_hours, 24);

  select o.short_id into v_payment_block_short_id
  from public.orders o
  left join public.reports r
    on r.order_id = o.id and r.type = 'rejected_proof_disputed'
  where o.customer_user_id = p_customer_user_id
    and o.status = 'cancelled'
    and o.cancel_reason = 'proof_rejected_final'
    and o.cancelled_at is not null
    and (
      (r.id is null and now() < o.cancelled_at + make_interval(secs => v_payment_block_hours * 3600))
      or r.appeal_status in ('pending', 'in_review')
      or (r.appeal_status = 'approved' and r.refund_status = 'pending')
    )
  order by o.cancelled_at desc
  limit 1;

  if v_payment_block_short_id is not null then
    -- El código es el contrato con la API (DB-16); el texto para el cliente lo pone ella. El `short_id` viaja en
    -- `detail` para que la app diga qué pedido resolver.
    raise exception using errcode = 'P0001', message = 'payment_block',
      hint = 'payment_block', detail = 'payment_block:' || v_payment_block_short_id;
  end if;

  if p_payment_intent in ('pending_cash', 'pending_yape') then
    v_contraentrega_decision := public.customer_contraentrega_decision(p_customer_user_id);

    if v_contraentrega_decision = 'risk_blocked' then
      raise exception 'Pago adelantado requerido para primer pedido.'
        using errcode = 'P0001';
    elsif v_contraentrega_decision = 'no_history' then
      if v_pickup_now then
        v_risk_flags := v_risk_flags || jsonb_build_object('pickupNowPresence', true);
      elsif not public.customer_gps_in_coverage(p_customer_gps_lat, p_customer_gps_lng, p_customer_gps_method) then
        raise exception 'Pago adelantado requerido para primer pedido.'
          using errcode = 'P0001';
      else
        v_requires_validation := true;
        v_validation_reason := coalesce(v_validation_reason, 'new_customer_local_gps');
        v_risk_flags := v_risk_flags || jsonb_build_object('newCustomerLocalGps', true);
      end if;
    end if;
  end if;

  if p_delivery_method = 'delivery' then
    if p_delivery_lat is null or p_delivery_lng is null then
      raise exception 'Coordenadas de entrega obligatorias para delivery' using errcode = 'P0001';
    end if;

    if not public.point_in_coverage_polygon(p_delivery_lat, p_delivery_lng) then
      raise exception 'Dirección fuera de la zona de reparto establecida para San Jacinto' using errcode = 'P0001';
    end if;

    if p_customer_gps_method is not null
       and p_customer_gps_method not in ('failed', 'manual_skip_prepaid') then
      if p_customer_gps_lat is null or p_customer_gps_lng is null then
        raise exception 'Coordenadas GPS del cliente incompletas' using errcode = 'P0001';
      end if;

      if public.geo_distance_km(p_customer_gps_lat, p_customer_gps_lng, p_delivery_lat::double precision, p_delivery_lng::double precision) > 0.4 then
        v_requires_validation := true;
        v_validation_reason := coalesce(v_validation_reason, 'gps_warning_zone');
        v_risk_flags := v_risk_flags || jsonb_build_object('gpsWarningZone', true);
      end if;
    end if;

    if p_customer_gps_method in ('failed', 'manual_skip_prepaid') then
      v_risk_flags := v_risk_flags || jsonb_build_object('gpsFallbackPrepaid', true);
    elsif p_customer_gps_accuracy_m is not null and p_customer_gps_accuracy_m > v_max_accuracy then
      v_risk_flags := v_risk_flags || jsonb_build_object('gpsLowAccuracy', true);
    end if;
  end if;

  if p_delivery_method = 'pickup' then
    v_delivery_fee := 0;
    v_band := null;
  else
    v_band := public.delivery_band_for_point(p_delivery_lat, p_delivery_lng);
    select value into v_bands from public.app_settings where key = 'delivery_bands';
    v_delivery_fee := coalesce((v_bands ->> v_band::text)::numeric, v_business.delivery_fee, 2.00);
  end if;

  insert into public.orders (
    business_id, customer_user_id, source, delivery_method, payment_intent,
    customer_name, customer_phone, delivery_address, delivery_reference,
    delivery_coordinates_lat, delivery_coordinates_lng,
    customer_gps_lat, customer_gps_lng, customer_gps_accuracy_m,
    customer_gps_distance_to_center_km, customer_gps_validated_at, customer_gps_method,
    order_amount, delivery_fee, status,
    delivery_distance_band, delivery_fee_source,
    customer_notes,
    delivery_coordinates_accuracy_m, delivery_location_confirmed_at,
    pickup_timing
  ) values (
    p_business_id, p_customer_user_id, p_source, p_delivery_method, p_payment_intent,
    p_customer_name, v_customer_phone, p_delivery_address, p_delivery_reference,
    p_delivery_lat, p_delivery_lng,
    p_customer_gps_lat, p_customer_gps_lng, p_customer_gps_accuracy_m,
    p_customer_gps_distance_to_center_km,
    case when p_customer_gps_method is not null then now() else null end,
    p_customer_gps_method,
    0, v_delivery_fee, 'pending_acceptance',
    v_band, 'system',
    left(nullif(btrim(regexp_replace(coalesce(p_customer_notes, ''), '\s+', ' ', 'g')), ''), 200),
    nullif(greatest(coalesce(p_delivery_accuracy_m, 0), 0), 0),
    p_delivery_confirmed_at,
    v_pickup_timing
  ) returning id, short_id, order_number into v_order_id, v_short_id, v_order_number;

  for v_item in select * from jsonb_array_elements(p_items)
  loop
    select * into v_menu_item from public.menu_items
      where id = (v_item ->> 'menu_item_id')::uuid and business_id = p_business_id;
    if not found then raise exception 'Un item no pertenece a este negocio' using errcode = 'P0001'; end if;
    if not v_menu_item.is_available then
      raise exception 'El item "%" no esta disponible', v_menu_item.name using errcode = 'P0001';
    end if;

    if p_source = 'customer_pwa'
       and not public.menu_item_orderable_now(
             v_menu_item.available_days,
             v_menu_item.available_from,
             v_menu_item.available_to) then
      raise exception 'El item "%" no se sirve en este turno', v_menu_item.name
        using errcode = 'P0001';
    end if;
    v_qty := greatest(1, coalesce((v_item ->> 'quantity')::int, 1));

    v_unit := v_menu_item.base_price;
    v_mods := '[]'::jsonb;
    -- Una repetida es un error: deduplicarla cambiaría el precio visto.
    if exists (
      select 1
      from jsonb_array_elements_text(coalesce(v_item -> 'modifiers', '[]'::jsonb)) as selected(option_id)
      group by selected.option_id::uuid
      having count(*) > 1
    ) then
      raise exception 'Hay una opción repetida en «%».', v_menu_item.name
        using errcode = 'P0001';
    end if;

    for v_optid in select value from jsonb_array_elements_text(coalesce(v_item -> 'modifiers', '[]'::jsonb))
    loop
      select o.name as oname, o.additional_price as oprice, g.name as gname into v_opt
        from public.menu_modifier_options o
        join public.menu_modifier_groups g on g.id = o.group_id
        where o.id = v_optid::uuid and o.is_available
          and exists (
            select 1 from public.menu_item_modifier_groups mig
            where mig.item_id = v_menu_item.id and mig.group_id = o.group_id
          );
      if not found then raise exception 'Modificador no valido para este item' using errcode = 'P0001'; end if;
      v_unit := v_unit + v_opt.oprice;
      v_mods := v_mods || jsonb_build_object('g', v_opt.gname, 'n', v_opt.oname, 'p', v_opt.oprice);
    end loop;

    -- Revisa también los grupos sin selección: pueden ser obligatorios.
    for v_group in
      select g.id, g.name, g.selection_type, g.is_required, g.min_selections, g.max_selections
      from public.menu_item_modifier_groups mig
      join public.menu_modifier_groups g on g.id = mig.group_id
      where mig.item_id = v_menu_item.id
      order by mig.display_order, g.id
    loop
      select count(*) into v_selection_count
      from jsonb_array_elements_text(coalesce(v_item -> 'modifiers', '[]'::jsonb)) as selected(option_id)
      join public.menu_modifier_options o on o.id = selected.option_id::uuid
      where o.group_id = v_group.id;

      if v_group.selection_type = 'single' then
        if v_selection_count > 1 then
          raise exception 'En «%» de «%» solo puedes elegir una opción.', v_group.name, v_menu_item.name
            using errcode = 'P0001';
        end if;
        if v_group.is_required and v_selection_count = 0 then
          raise exception 'Elige una opción de «%» en «%».', v_group.name, v_menu_item.name
            using errcode = 'P0001';
        end if;
      else
        if v_group.max_selections is not null and v_selection_count > v_group.max_selections then
          raise exception 'En «%» de «%» puedes elegir hasta % %.', v_group.name, v_menu_item.name,
            v_group.max_selections, case when v_group.max_selections = 1 then 'opción' else 'opciones' end
            using errcode = 'P0001';
        end if;
        v_selection_min := greatest(1, v_group.min_selections);
        if v_group.is_required and v_selection_count < v_selection_min then
          raise exception 'Elige al menos % % de «%» en «%».', v_selection_min,
            case when v_selection_min = 1 then 'opción' else 'opciones' end, v_group.name, v_menu_item.name
            using errcode = 'P0001';
        end if;
      end if;
    end loop;

    v_line_total := round(v_unit * v_qty, 2);
    v_order_amount := v_order_amount + v_line_total;

    insert into public.customer_order_items (
      order_id, menu_item_id, item_name_snapshot, base_price_snapshot,
      quantity, unit_price, line_total, note
    ) values (
      v_order_id, v_menu_item.id, v_menu_item.name, v_menu_item.base_price,
      v_qty, v_unit, v_line_total, nullif(v_item ->> 'note', '')
    ) returning id into v_coi_id;

    for v_mod in select * from jsonb_array_elements(v_mods)
    loop
      insert into public.customer_order_item_modifiers (
        item_id, group_name_snapshot, option_name_snapshot, additional_price_snapshot
      ) values (v_coi_id, v_mod ->> 'g', v_mod ->> 'n', (v_mod ->> 'p')::numeric);
    end loop;
  end loop;

  if p_delivery_method = 'delivery' and v_delivery_fee > 0 then
    select value into v_promo
      from public.app_settings
     where key = 'promo_free_delivery'
       for update;

    if found then
      v_promo_code   := v_promo ->> 'code';
      v_promo_active := coalesce((v_promo ->> 'active')::boolean, false);
      v_promo_max    := (v_promo ->> 'max_redemptions')::int;

      if v_promo_active
         and v_promo_code is not null
         and v_promo_max is not null
         and public.current_service_date()
               between (v_promo ->> 'from')::date and (v_promo ->> 'to')::date
      then
        select count(*) into v_promo_taken
          from public.promo_redemptions
         where promo_code = v_promo_code
           and status in ('reserved', 'redeemed');

        if v_promo_taken < v_promo_max then
          select cp.phone into v_verified_phone
            from public.customer_profiles cp
           where cp.user_id = p_customer_user_id
             and cp.phone_verified_at is not null;

          if v_verified_phone is not null then
            select count(*) into v_prior_delivered
              from public.orders o
             where o.status = 'delivered'
               and (o.customer_user_id = p_customer_user_id
                    or o.customer_phone = v_verified_phone);

            v_had_history := public.customer_trusted_for_contraentrega(p_customer_user_id);

            insert into public.promo_redemptions (
              promo_code, customer_user_id, verified_phone, order_id,
              status, waived_amount, distance_band,
              prior_delivered_count, had_delivery_history
            ) values (
              v_promo_code, p_customer_user_id, v_verified_phone, v_order_id,
              'reserved', v_delivery_fee, v_band,
              v_prior_delivered, v_had_history
            )
            on conflict do nothing
            returning id into v_redemption_id;

            if v_redemption_id is not null then
              v_promo_applied := true;
              v_delivery_fee  := 0;
              v_fee_source    := 'promo';
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;

  -- ── PROMO DE ENVÍO GRATIS POR PLATO (0227: días de semana; 0230: fecha de
  -- corte) ─────────────────────────────────────────────────────────────────
  -- Mismo sitio y mismo criterio que siempre: hay que decidir antes de las
  -- validaciones de pago, que leen `v_delivery_fee`. `v_delivery_fee > 0` hace
  -- que si la promo de lanzamiento (arriba) ya dejó el envío en 0, este bloque
  -- no tenga nada que hacer.
  if p_source = 'customer_pwa'
     and p_delivery_method = 'delivery'
     and v_delivery_fee > 0
  then
    -- "Únicamente ese plato": el carrito no puede tener más de un menu_item_id
    -- distinto. La cantidad de ese plato no importa, ni si lleva modificadores.
    select count(distinct (elem ->> 'menu_item_id')) into v_item_promo_distinct
      from jsonb_array_elements(p_items) elem;

    if v_item_promo_distinct = 1 then
      select mi.free_delivery_days, mi.free_delivery_until
        into v_item_promo_days, v_item_free_delivery_until
        from public.menu_items mi
       where mi.id = (p_items -> 0 ->> 'menu_item_id')::uuid
         and mi.business_id = p_business_id;

      -- Las dos condiciones se combinan por "o": basta con que una aplique.
      if public.menu_item_free_delivery_day(v_item_promo_days)
         or public.menu_item_free_delivery_until(v_item_free_delivery_until)
      then
        v_delivery_fee := 0;
        v_fee_source   := 'promo';
      end if;
    end if;
  end if;

  select (value #>> '{}')::numeric into v_threshold from public.app_settings where key = 'prepay_threshold';
  v_threshold := coalesce(v_threshold, 80);
  if v_order_amount + v_delivery_fee > v_threshold and p_payment_intent <> 'prepaid' then
    raise exception 'El total con envio (S/ %) pasa de S/ %, asi que el pago debe ser adelantado.',
      to_char(v_order_amount + v_delivery_fee, 'FM999990.00'),
      to_char(v_threshold, 'FM999990.00')
      using errcode = 'P0001';
  end if;

  if p_payment_intent = 'pending_cash' and p_client_pays_with is not null
     and p_client_pays_with < v_order_amount + v_delivery_fee then
    raise exception 'El monto con que pagaras (S/ %) no cubre el total del pedido (S/ %)',
      to_char(p_client_pays_with, 'FM999990.00'),
      to_char(v_order_amount + v_delivery_fee, 'FM999990.00')
      using errcode = 'P0001';
  end if;

  if p_payment_intent = 'pending_cash' and p_client_pays_with is not null then
    select (value #>> '{}')::numeric into v_max_bill from public.app_settings where key = 'max_cash_bill';
    v_max_bill := coalesce(v_max_bill, 100);

    v_max_change := public.effective_max_change(p_business_id);

    if p_client_pays_with > v_max_bill then
      raise exception 'El billete máximo aceptado es S/%. Usa un billete menor o paga con Yape/Plin.', v_max_bill
        using errcode = 'P0001';
    end if;

    if p_client_pays_with - (v_order_amount + v_delivery_fee) > v_max_change then
      raise exception 'El vuelto requerido (S/%) supera el vuelto disponible esta noche (S/%). Paga con un billete menor o usa Yape/Plin.',
        to_char(p_client_pays_with - (v_order_amount + v_delivery_fee), 'FM999990.00'),
        v_max_change
        using errcode = 'P0001';
    end if;
  end if;

  select value into v_location from public.app_settings where key = 'validation';
  v_vthreshold := coalesce((v_location ->> 'amountThreshold')::numeric, 80);
  v_same_phone_window := coalesce((v_location ->> 'samePhoneWindowMinutes')::int, 30);
  v_same_phone_threshold := coalesce((v_location ->> 'samePhoneThreshold')::int, 3);
  v_nearby_window := coalesce((v_location ->> 'nearbyAddressWindowMinutes')::int, 60);
  v_nearby_radius_m := coalesce((v_location ->> 'nearbyAddressRadiusM')::numeric, 200);
  v_nearby_threshold := coalesce((v_location ->> 'nearbyAddressThreshold')::int, 3);
  v_high_ticket_amount := coalesce((v_location ->> 'newPhoneHighTicketAmount')::numeric, 50);
  v_high_ticket_threshold := coalesce((v_location ->> 'newPhoneHighTicketThreshold')::int, 3);
  v_spike_days := coalesce((v_location ->> 'spikeLookbackDays')::int, 14);
  v_spike_multiplier := coalesce((v_location ->> 'spikeMultiplier')::numeric, 2);
  v_spike_min := coalesce((v_location ->> 'spikeMinimumOrdersPerHour')::int, 6);

  select count(*) into v_same_phone_count
  from public.orders o
  where o.customer_phone = v_customer_phone
    and o.created_at >= now() - make_interval(mins => v_same_phone_window)
    and o.status <> 'cancelled';
  if v_same_phone_count >= v_same_phone_threshold then
    v_requires_validation := true;
    v_validation_reason := coalesce(v_validation_reason, 'same_phone_burst');
    v_risk_flags := v_risk_flags || jsonb_build_object('samePhoneBurst', true);
  end if;

  if p_delivery_lat is not null and p_delivery_lng is not null then
    select count(*) into v_nearby_count
    from public.orders o
    where o.business_id = p_business_id
      and o.delivery_coordinates_lat is not null
      and o.delivery_coordinates_lng is not null
      and o.created_at >= now() - make_interval(mins => v_nearby_window)
      and o.status <> 'cancelled'
      and public.geo_distance_km(
        o.delivery_coordinates_lat::double precision,
        o.delivery_coordinates_lng::double precision,
        p_delivery_lat::double precision,
        p_delivery_lng::double precision
      ) <= (v_nearby_radius_m / 1000.0);
    if v_nearby_count >= v_nearby_threshold then
      v_requires_validation := true;
      v_validation_reason := coalesce(v_validation_reason, 'nearby_address_burst');
      v_risk_flags := v_risk_flags || jsonb_build_object('nearbyAddressBurst', true);
    end if;
  end if;

  v_night_start := (date_trunc('day', now() at time zone 'America/Lima') + interval '18 hours') at time zone 'America/Lima';
  if now() < v_night_start then
    v_night_start := v_night_start - interval '1 day';
  end if;

  if v_order_amount >= v_high_ticket_amount then
    with nightly_orders as (
      select o.*
      from public.orders o
      where o.business_id = p_business_id
        and o.created_at >= v_night_start
        and o.order_amount >= v_high_ticket_amount
        and o.status <> 'cancelled'
        and o.customer_phone is not null
    ),
    new_phones as (
      select distinct no.customer_phone
      from nightly_orders no
      where not exists (
        select 1
        from public.orders prior
        where prior.customer_phone = no.customer_phone
          and prior.id <> no.id
          and prior.created_at < v_night_start
          and prior.status <> 'cancelled'
      )
    )
    select count(*) into v_new_high_ticket_count from new_phones;

    if v_new_high_ticket_count >= v_high_ticket_threshold then
      v_requires_validation := true;
      v_validation_reason := coalesce(v_validation_reason, 'new_phone_high_ticket_burst');
      v_risk_flags := v_risk_flags || jsonb_build_object('newPhoneHighTicketBurst', true);
    end if;
  end if;

  select count(*) into v_recent_hour_count
  from public.orders o
  where o.business_id = p_business_id
    and o.created_at >= now() - interval '1 hour'
    and o.status <> 'cancelled';

  select avg(hour_count)::numeric into v_avg_hourly
  from (
    select date_trunc('hour', o.created_at) as bucket, count(*) as hour_count
    from public.orders o
    where o.business_id = p_business_id
      and o.created_at >= now() - make_interval(days => v_spike_days)
      and o.created_at < now() - interval '1 hour'
      and o.status <> 'cancelled'
    group by 1
  ) h;

  if v_recent_hour_count >= v_spike_min
     and v_avg_hourly is not null
     and v_recent_hour_count > (v_avg_hourly * v_spike_multiplier) then
    v_requires_validation := true;
    v_validation_reason := coalesce(v_validation_reason, 'order_spike');
    v_risk_flags := v_risk_flags || jsonb_build_object('orderSpike', true);
    if not exists (
      select 1 from public.admin_alerts
      where type = 'fraud_order_spike'
        and created_at >= now() - interval '1 hour'
        and resolved_at is null
    ) then
      insert into public.admin_alerts (type, payload)
      values ('fraud_order_spike', jsonb_build_object(
        'businessId', p_business_id,
        'recentHourCount', v_recent_hour_count,
        'averageHourlyCount', v_avg_hourly,
        'orderId', v_order_id
      ));
    end if;
  end if;

  if p_payment_intent = 'prepaid' then
    v_status := 'pending_acceptance';
  else
    if (not exists (
          select 1 from public.orders o
          where o.customer_phone = v_customer_phone and o.id <> v_order_id and o.status <> 'cancelled'
        ))
       or (select count(*) from public.customer_strikes where phone = v_customer_phone) >= 1
       or (p_delivery_reference is not null
           and (select count(*) from public.customer_strikes where delivery_reference = p_delivery_reference) >= 1)
       or v_order_amount >= v_vthreshold
    then
      v_requires_validation := true;
      v_validation_reason := coalesce(v_validation_reason, 'standard_validation_rule');
    end if;

    if v_requires_validation then
      if v_pickup_now then
        v_risk_flags := v_risk_flags || jsonb_build_object('resolvedAtCounter', true);
      else
        v_status := 'validando';
      end if;
    end if;
  end if;

  update public.orders set
    order_amount = v_order_amount,
    delivery_fee = v_delivery_fee,
    delivery_fee_source = v_fee_source,
    status = v_status,
    requires_validation = v_requires_validation,
    validation_reason_code = v_validation_reason,
    risk_flags = v_risk_flags,
    client_pays_with = (case when p_payment_intent = 'pending_cash' then p_client_pays_with end),
    change_to_give = (case
      when p_payment_intent = 'pending_cash' and p_client_pays_with is not null
      then round(p_client_pays_with - (v_order_amount + v_delivery_fee), 2)
    end)
  where id = v_order_id;

  insert into public.domain_events (aggregate_type, aggregate_id, event_type, payload)
  values ('order', v_order_id, 'OrderCreated', jsonb_build_object(
    'shortId', v_short_id, 'businessId', p_business_id, 'status', v_status,
    'orderAmount', v_order_amount, 'deliveryMethod', p_delivery_method,
    'pickupTiming', v_pickup_timing,
    'requiresValidation', v_requires_validation, 'riskFlags', v_risk_flags
  ));

  insert into public.order_event_log (order_id, event_type, actor_role, actor_user_id, data)
  values (v_order_id, 'order.created', 'cliente', p_customer_user_id,
    jsonb_build_object(
      'itemCount', jsonb_array_length(p_items),
      'status', v_status,
      'requiresValidation', v_requires_validation,
      'validationReasonCode', v_validation_reason,
      'riskFlags', v_risk_flags
    ));

  return jsonb_build_object(
    'id', v_order_id, 'shortId', v_short_id, 'orderNumber', v_order_number,
    'status', v_status, 'orderAmount', v_order_amount, 'deliveryFee', v_delivery_fee,
    'total', v_order_amount + v_delivery_fee,
    'promoApplied', v_promo_applied,
    'pickupTiming', v_pickup_timing
  );
end;
$function$;
REVOKE ALL ON FUNCTION public.create_customer_order(
  uuid, uuid, public.delivery_method, public.payment_intent, text, text, jsonb,
  text, text, numeric, numeric, public.order_source, numeric,
  double precision, double precision, double precision, numeric, text, text,
  integer, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_customer_order(
  uuid, uuid, public.delivery_method, public.payment_intent, text, text, jsonb,
  text, text, numeric, numeric, public.order_source, numeric,
  double precision, double precision, double precision, numeric, text, text,
  integer, timestamptz, text) TO service_role;
