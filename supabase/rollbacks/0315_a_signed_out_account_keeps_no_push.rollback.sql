-- Rollback de 0315: cerrar la última sesión deja de quitar los registros de avisos sin sesión.
--
-- QUÉ SE PIERDE: vuelve CAX-B-009 para los registros de antes de la 0312: si falla la baja que pide la web, un teléfono
-- perdido sigue recibiendo después de «cerrar en todos». Los registros atados a su sesión siguen yéndose con ella (0312).
-- Lo que la 0315 quitó no vuelve: esos aparatos se registran otra vez al entrar.
--
-- No depende de la API ni de otra migración. Se quita por la función: su dueño es `postgres`, y el de `auth.sessions` no.
-- Espera 5 s como mucho; si no entra, falla (55P03) y no cambia nada.
-- Sin BEGIN/COMMIT: la CLI ya envuelve el archivo en su transacción, y uno propio la partiría.

do $quitar$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '5s', true);
  drop function if exists public.drop_push_of_signed_out_accounts() cascade;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$quitar$;
