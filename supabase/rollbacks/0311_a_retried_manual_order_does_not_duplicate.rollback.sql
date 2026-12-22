-- Rollback de 0311.
--
-- ORDEN: primero el panel de negocios, después la API y al final esto. Con la API anterior la clave
-- se ignora y el panel nuevo seguiría diciendo «si ya entró, no se duplica», que dejaría de ser
-- cierto (las pestañas abiertas lo muestran hasta recargar). Y la API nueva llama a
-- `create_manual_order_idempotently`: sin ella no crea pedidos manuales.
-- QUÉ SE PIERDE: las claves de los pedidos manuales. Los pedidos no se tocan, pero un reintento
-- pendiente vuelve a poder duplicarse, como antes de la 0311.

begin;

drop function if exists public.create_manual_order_idempotently(uuid, uuid, text, jsonb);

delete from public.creation_idempotency where scope = 'create_manual_order';

alter table public.creation_idempotency
  drop constraint if exists creation_idempotency_scope_check;
alter table public.creation_idempotency
  add constraint creation_idempotency_scope_check
  check (scope in ('create_order', 'create_courier_order'));

comment on table public.creation_idempotency is
  'Idempotencia de la CREACION de pedidos (restaurantes y Entregas). PK (user_id, scope, key): la clave es del usuario. Se escribe dentro de create_order_idempotently, en la misma transaccion que el pedido. RLS ACTIVADA y SIN POLICIES a proposito: solo la tocan las funciones SECURITY DEFINER y el API con service_role. No anadir policies: guarda cuerpos de respuesta ya emitidos.';

commit;
