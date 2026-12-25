-- =============================================================================
-- 0307 · Los roles de cliente pierden la escritura directa de las tablas del servidor
-- =============================================================================
--
-- CAX-001 (Codex, lote A R1, 2026-12-20). Plan de Fable: `tindivo-auditorias/
-- 2026-12-20-version-final-r1/debate/plan-base-fable.md` §1. Seguridad que roza dinero.
--
-- POR QUÉ
--   `ord_admin_all` (0004) deja a un admin escribir `orders` directo por PostgREST con su JWT, y
--   `anon` y `authenticated` tenían INSERT, UPDATE, DELETE y TRUNCATE en 42 de las 60 tablas de
--   `public` (los privilegios por defecto de Supabase; medido en local sobre la 0306). Con eso,
--   una sesión de admin podía cancelar un pago confirmado como `no_show` (sin devolución), reabrir
--   un cancelado y cancelarlo otra vez, o sacar un pedido de `delivered`, sin pasar por ninguna
--   guarda de `advance_order`. Lo mismo valía para `businesses`, `cash_settlements`,
--   `courier_orders`, `customer_strikes`, `restaurant_payments`, `users`, `user_roles`, `drivers`,
--   `app_settings` y `business_payment_qrs` (la cuenta Yape de cobro de cualquier negocio, por
--   `bpq_admin_all`), cuyas políticas de escritura de admin son las `*_admin_all`.
--
-- QUÉ CAMBIA
--   0 · Antes de tocar nada se guarda en `public.migration_preimages` (0304) el ACL de cada
--       relación de `public` (`relacl`) y los privilegios por defecto de `postgres` para tablas en
--       `public`. El rollback restaura esa preimagen y se niega si no existe: no depende de una
--       lista medida en una base concreta. Si la 0307 se repite, la preimagen original se queda.
--       Al terminar guarda también cómo dejó cada una (`relacl_after:` y `default_acl_after:`): con eso
--       el rollback distingue lo que alguien cambió después, y no lo pisa (CAX-A2-003).
--       Un GRANT o un REVOKE no bloquea la tabla: solo escribe su fila de `pg_class` (o la de
--       `pg_default_acl`). Por eso, antes de leer, se vuelve a dar al dueño el SELECT que ya tiene: no
--       cambia ningún permiso, pero toma esa fila hasta el final. Un permiso confirmado antes entra en
--       la preimagen; uno que llegue después espera y, si esto confirma, falla él («tuple concurrently
--       updated»): nadie pisa a nadie en silencio. Cada espera tiene 10 s como mucho; si no entra,
--       falla sin cambiar nada y se repite el push.
--   1 · `anon` y `authenticated` pierden INSERT, UPDATE, DELETE y TRUNCATE en todas las tablas de
--       `public`.
--   2 · `authenticated` recupera INSERT, UPDATE y DELETE solo en las tablas donde hay una política
--       de escritura de dueño (owner o self) y que las webs escriben con su JWT (inventario del plan
--       §1, revisado con `rg` el 2026-12-20): `address_directory`, `business_schedule`,
--       `business_service_days`, `customer_addresses`, `menu_categories`,
--       `menu_item_modifier_groups`, `menu_items`, `menu_modifier_groups` y `menu_modifier_options`;
--       y solo INSERT en `order_review_dismissals`. `business_payment_qrs`, `driver_availability` y
--       `push_subscriptions` NO vuelven: las webs solo las leen y las escribe `apps/api` con
--       `service_role`. `anon` no recupera nada: no cumple ninguna política de escritura.
--       Ojo: los precios de `menu_*` son dinero, y estado de pedido no hay ninguno. Las políticas
--       `*_admin_all FOR ALL` de esas tablas siguen dejando que un JWT de admin las escriba para
--       cualquier negocio (riesgo residual anotado en DA-31).
--   3 · Los privilegios por defecto de `postgres` en `public` dejan de dar escritura a `anon` y
--       `authenticated`: una tabla nueva nace cerrada y se abre a mano, con su política.
--
-- QUÉ NO CAMBIA: SELECT, REFERENCES, TRIGGER, MAINTAIN y las secuencias; las políticas (las
-- `*_admin_all` se quedan: sin el privilegio de tabla ya no alcanzan para escribir);
-- `service_role`, la API y las funciones SECURITY DEFINER. Las únicas funciones SECURITY INVOKER
-- que escriben tablas son `customer_address_save` y `customer_address_delete` (sobre
-- `customer_addresses`, que sigue abierta) y `keep_phone_restrictions` (sin EXECUTE para clientes).
--
-- Fuera de alcance: los privilegios por defecto de `supabase_admin` en `public` (no se crean
-- tablas con ese rol desde las migraciones). Endurecer `orders` en la propia tabla (estados
-- terminales con un trigger) queda como DA-31 en `Docs/trabajo/decisiones-abiertas.md`.
--
-- Idempotente: la preimagen usa ON CONFLICT DO NOTHING; REVOKE y GRANT se pueden repetir.
-- Rollback: supabase/rollbacks/0307_client_roles_lose_direct_writes_on_server_owned_tables.rollback.sql
-- =============================================================================

-- 0 · Preimagen (antes de cualquier REVOKE), con cada permiso ya tomado.
do $tomar$
declare
  r record;
begin
  -- Hasta el final de la transacción: los REVOKE y GRANT de abajo también esperan con límite.
  perform set_config('lock_timeout', '10s', true);
  for r in select format('%I.%I', n.nspname, c.relname) as rel, c.relowner::regrole as dueno
             from pg_class c
             join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
            order by 1 loop
    execute format('grant select on table %s to %s', r.rel, r.dueno);
  end loop;
  alter default privileges for role postgres in schema public grant select on tables to postgres;
end
$tomar$;

insert into public.migration_preimages (migration, item, existed, value)
select '0307', 'relacl:' || format('%I.%I', n.nspname, c.relname), true, to_jsonb(c.relacl::text[])
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p', 'v', 'm', 'f')
on conflict (migration, item) do nothing;

insert into public.migration_preimages (migration, item, existed, value)
select '0307', 'default_acl:postgres:public:r', d.defaclacl is not null, to_jsonb(d.defaclacl::text[])
  from (select (select da.defaclacl from pg_default_acl da
                 where da.defaclrole = 'postgres'::regrole
                   and da.defaclnamespace = 'public'::regnamespace
                   and da.defaclobjtype = 'r') as defaclacl) d
on conflict (migration, item) do nothing;

-- 1 · Fuera la escritura directa.
revoke insert, update, delete, truncate on all tables in schema public from anon;
revoke insert, update, delete, truncate on all tables in schema public from authenticated;

-- 2 · Lo que las webs escriben con su JWT, con política de dueño.
grant insert, update, delete on table
  public.address_directory,
  public.business_schedule,
  public.business_service_days,
  public.customer_addresses,
  public.menu_categories,
  public.menu_item_modifier_groups,
  public.menu_items,
  public.menu_modifier_groups,
  public.menu_modifier_options
  to authenticated;
grant insert on table public.order_review_dismissals to authenticated;

-- 3 · Una tabla nueva nace cerrada.
alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate on tables from anon, authenticated;

-- 4 · Cómo quedó.
insert into public.migration_preimages (migration, item, existed, value)
select '0307', 'relacl_after:' || format('%I.%I', n.nspname, c.relname), true, to_jsonb(c.relacl::text[])
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p', 'v', 'm', 'f')
on conflict (migration, item) do nothing;

insert into public.migration_preimages (migration, item, existed, value)
select '0307', 'default_acl_after:postgres:public:r', d.defaclacl is not null, to_jsonb(d.defaclacl::text[])
  from (select (select da.defaclacl from pg_default_acl da
                 where da.defaclrole = 'postgres'::regrole
                   and da.defaclnamespace = 'public'::regnamespace
                   and da.defaclobjtype = 'r') as defaclacl) d
on conflict (migration, item) do nothing;

-- 5 · Una tabla creada entre la captura y el REVOKE perdería permisos que nadie guardó: se repite.
do $check$
declare
  v_sin text;
begin
  select string_agg(substr(d.item, length('relacl_after:') + 1), ', ') into v_sin
    from public.migration_preimages d
   where d.migration = '0307' and d.item like 'relacl_after:%'
     and not exists (select 1 from public.migration_preimages a
                      where a.migration = '0307'
                        and a.item = 'relacl:' || substr(d.item, length('relacl_after:') + 1));
  if v_sin is not null then
    raise exception '0307: % se creó mientras se aplicaba esta migración y no se guardó qué permisos tenía. Repite el push.', v_sin;
  end if;
end
$check$;
