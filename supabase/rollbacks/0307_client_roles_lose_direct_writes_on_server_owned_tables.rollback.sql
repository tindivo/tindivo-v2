-- Rollback de 0307: `anon` y `authenticated` vuelven a tener la escritura directa de tabla que tenían antes,
-- tabla por tabla, con la preimagen medida en la base local el 2026-12-20 (en la 0306), y los privilegios por
-- defecto de `postgres` en `public` vuelven a darles escritura. No se usa `ON ALL TABLES`: una tabla que
-- no la tenía (las de abajo) no la gana.
-- Reabre CAX-001: con un JWT de admin se puede volver a escribir `orders`, `businesses`, `business_charges`
-- (que su RLS sigue negando), `users`, `user_roles`, `drivers` y `app_settings` sin pasar por la API.
--
-- Preimagen:
--   · Sin escritura para ninguno de los dos (no se les concede nada): creation_idempotency,
--     customer_profiles, customer_security_notices, migration_preimages, ops_alert_throttle,
--     order_reviews, outbox_events, phone_assignments, phone_restrictions, phone_transfer_challenges,
--     push_devices, reports, retention_storage_tombstones, store_events, terms_acceptance.
--   · store_categories, store_products, store_product_images: `authenticated` con INSERT, UPDATE y DELETE.
--   · order_review_dismissals: `authenticated` con INSERT (la 0307 se lo deja; se repite por claridad).
--   · Las otras 42: INSERT, UPDATE, DELETE y TRUNCATE para `anon` y `authenticated`.
-- No hay datos que migrar.

grant insert, update, delete, truncate on table
  public.address_directory,
  public.admin_alerts,
  public.app_settings,
  public.business_charges,
  public.business_payment_qrs,
  public.business_schedule,
  public.business_service_days,
  public.businesses,
  public.cash_settlements,
  public.courier_order_events,
  public.courier_orders,
  public.customer_addresses,
  public.customer_incidents,
  public.customer_order_item_modifiers,
  public.customer_order_items,
  public.customer_otp_attempts,
  public.customer_strikes,
  public.delivery_zones,
  public.directory_businesses,
  public.domain_events,
  public.driver_availability,
  public.driver_restaurants,
  public.drivers,
  public.fraud_coverage_claims,
  public.idempotency_keys,
  public.map_landmarks,
  public.menu_categories,
  public.menu_item_modifier_groups,
  public.menu_items,
  public.menu_modifier_groups,
  public.menu_modifier_options,
  public.order_assignment_rejections,
  public.order_event_log,
  public.order_status_history,
  public.order_transfer_requests,
  public.orders,
  public.promo_redemptions,
  public.push_delivery_log,
  public.push_subscriptions,
  public.restaurant_payments,
  public.user_roles,
  public.users
  to anon, authenticated;

grant insert, update, delete on table
  public.store_categories,
  public.store_products,
  public.store_product_images
  to authenticated;

grant insert on table public.order_review_dismissals to authenticated;

alter default privileges for role postgres in schema public
  grant insert, update, delete, truncate on tables to anon, authenticated;
