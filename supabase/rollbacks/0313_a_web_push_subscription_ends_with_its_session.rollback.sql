-- Rollback de 0313: la suscripción de la web deja de ir atada a su sesión.
--
-- ORDEN: primero la API anterior, después esto. La API nueva escribe `session_id`: sin la columna no puede activar los
-- avisos ni responder si están activos. No hace falta para revertir la versión final: la 0313 no toca nada de la 0302 a
-- la 0311 y `scripts/version-final-recuperacion.mjs` la deja puesta.
--
-- QUÉ SE PIERDE: qué sesión activó cada suscripción. No se borra ninguna: todas siguen recibiendo, y vuelve el fallo de
-- CAX-B-009 (cerrar sesión con las dos bajas fallidas deja los avisos puestos). Al reaplicar, se atan solas al abrir
-- la web.
--
-- Espera 5 s como mucho; si no entra, falla (55P03) y no cambia nada.
-- Sin BEGIN/COMMIT: la CLI ya envuelve el archivo en su transacción, y uno propio la partiría.

do $unlink$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '5s', true);
  -- Se lleva la FK y el índice.
  alter table public.push_subscriptions drop column if exists session_id;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$unlink$;
