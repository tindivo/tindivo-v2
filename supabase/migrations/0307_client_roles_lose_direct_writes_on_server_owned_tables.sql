-- =============================================================================
-- 0307 · Los roles de cliente pierden la escritura directa de las tablas del servidor
-- =============================================================================
--
-- CAX-001 (Codex, lote A R1, 2026-12-20). Plan de Fable: `tindivo-auditorias/
-- 2026-12-20-version-final-r1/debate/plan-base-fable.md` §1. Seguridad que roza dinero.
--
-- POR QUÉ
--   `ord_admin_all` (0004) deja a un admin escribir `orders` directo por PostgREST con su JWT, y
--   `anon` y `authenticated` tenían INSERT, UPDATE, DELETE y TRUNCATE en 44 de las 60 tablas de
--   `public` (los privilegios por defecto de Supabase; la 0100 lo midió en producción). Con eso,
--   una sesión de admin podía cancelar un pago confirmado como `no_show` (sin devolución), reabrir
--   un cancelado y cancelarlo otra vez, o sacar un pedido de `delivered`, sin pasar por ninguna
--   guarda de `advance_order`. Lo mismo valía para `businesses`, `cash_settlements`,
--   `courier_orders`, `customer_strikes`, `restaurant_payments`, `users`, `user_roles`, `drivers` y
--   `app_settings`, cuyas únicas políticas de escritura son las `*_admin_all`.
--
-- QUÉ CAMBIA
--   1 · `anon` y `authenticated` pierden INSERT, UPDATE, DELETE y TRUNCATE en todas las tablas de
--       `public`.
--   2 · `authenticated` recupera INSERT, UPDATE y DELETE solo en las tablas donde hay una política
--       de escritura de dueño (owner, self o driver) y que las webs escriben con su JWT (inventario
--       del plan §1): `address_directory`, `business_payment_qrs`, `business_schedule`,
--       `business_service_days`, `customer_addresses`, `driver_availability`, `menu_categories`,
--       `menu_item_modifier_groups`, `menu_items`, `menu_modifier_groups`, `menu_modifier_options`
--       y `push_subscriptions`; y solo INSERT en `order_review_dismissals`. Ninguna es dinero ni
--       estado de pedido. `anon` no recupera nada: no cumple ninguna política de escritura.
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
-- Idempotente: REVOKE y GRANT se pueden repetir.
-- Rollback: supabase/rollbacks/0307_client_roles_lose_direct_writes_on_server_owned_tables.rollback.sql
-- =============================================================================

revoke insert, update, delete, truncate on all tables in schema public from anon;
revoke insert, update, delete, truncate on all tables in schema public from authenticated;

grant insert, update, delete on table
  public.address_directory,
  public.business_payment_qrs,
  public.business_schedule,
  public.business_service_days,
  public.customer_addresses,
  public.driver_availability,
  public.menu_categories,
  public.menu_item_modifier_groups,
  public.menu_items,
  public.menu_modifier_groups,
  public.menu_modifier_options,
  public.push_subscriptions
  to authenticated;
grant insert on table public.order_review_dismissals to authenticated;

alter default privileges for role postgres in schema public
  revoke insert, update, delete, truncate on tables from anon, authenticated;
