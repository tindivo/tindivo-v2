-- Rollback de 0311: quita `create_manual_order_idempotently`.
--
-- ORDEN: primero el panel de negocios, después la API y al final esto. Con la API anterior la clave
-- se ignora y el panel nuevo seguiría diciendo «si ya entró, no se duplica», que dejaría de ser
-- cierto (las pestañas abiertas lo muestran hasta recargar). Y la API nueva llama a esta función: sin
-- ella no crea pedidos manuales (falla, no duplica).
--
-- QUÉ PERMANECE (CAX-A2-002, Codex, versión final): las claves ya registradas y el ámbito
-- `create_manual_order` del CHECK. No estorban a la API anterior y se purgan solas a los 7 días (0252).
-- Borrarlas y volver a estrechar el CHECK obligaba a bloquear la tabla que usan TODAS las creaciones de
-- pedidos, podía fallar por una creación en curso y perdía la protección al reaplicar.
-- Una creación que ya empezó termina bien, con su clave. Al reaplicar la 0311, un reintento de estos
-- días devuelve el mismo pedido.
--
-- Sin BEGIN/COMMIT: la CLI ya envuelve el archivo en su transacción, y uno propio la partiría.

drop function if exists public.create_manual_order_idempotently(uuid, uuid, text, jsonb);
