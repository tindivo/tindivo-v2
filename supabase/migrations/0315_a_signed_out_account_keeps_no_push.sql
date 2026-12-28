-- ============================================================================
-- 0315 — una cuenta sin ninguna sesión no conserva registros de avisos
-- ============================================================================
--
-- PROBLEMA (CAX-B-009, Codex, versión final). La 0312 ata cada registro de avisos a su sesión, y al cerrarla se va con
-- ella. Los registros de antes tienen `session_id` NULL: solo los quita el DELETE que la web pide antes de «cerrar en todos
-- los dispositivos». Si ese DELETE falla y el cierre no, el teléfono perdido sigue recibiendo los avisos de la cuenta.
--
-- ARREGLO. Lo decide la base, en la misma transacción del cierre: cuando a una cuenta no le queda NINGUNA sesión, se van
-- también sus registros sin sesión. «Cerrar en todos» borra todas de una vez, así que siempre entra aquí; no depende de lo
-- que alcance a pedir el aparato. `send-push`, la API, las webs y las apps no cambian.
--
-- A QUIÉN DEJA SIN AVISOS: a nadie que siga dentro. Un aparato con la sesión abierta tiene su fila en `auth.sessions`, y
-- mientras exista una de la cuenta no se toca ningún registro sin sesión. Por eso no se eligió:
--   · No avisar a ningún registro sin sesión: apagaría los aparatos con la sesión abierta que aún no se han vuelto a atar.
--   · Comparar fechas al despachar: `created_at` no cambia al registrarse otra vez y `updated_at` se mueve con cada envío,
--     así que apagaría a quien volvió a entrar en el mismo navegador. Y sin marca, un ingreso nuevo los reviviría.
--   · Atar los de antes a alguna sesión de la cuenta: con dos aparatos no se sabe a cuál, y salir de uno apagaría el otro.
--
-- DOS CIERRES A LA VEZ. Si las dos últimas sesiones se cierran al mismo tiempo, cada cierre veía viva la del otro y ninguno
-- borraba. Por eso se hace fila por cuenta. No espera a nadie más: quien toma ese candado ya borró sus sesiones, y ninguna
-- otra función lo usa. Vale en READ COMMITTED, el nivel por defecto, con el que trabaja Auth. Solo hacen fila las cuentas que
-- aún tienen registros sin sesión: con un candado por cada una, cerrar miles de golpe agotaba la memoria de Postgres.
--
-- INTERBLOQUEOS QUE QUEDAN. Uno, con el aparato que ata su registro de antes. El cierre bloquea la sesión y luego el
-- registro; el aparato (0312) bloquea el registro y luego la sesión, por la clave foránea. Si se cruzan en el mismo
-- instante, Postgres corta a uno al segundo y el otro sigue: si cae el registro, no queda atado; si cae el cierre, falla
-- entero y se repite. No se puede poner en el mismo orden desde aquí: un trigger de `auth.sessions` corre con la sesión ya
-- bloqueada, y saltarse el registro ocupado lo dejaría sonando. Solo pasa con registros de antes de la 0312 y se acaba
-- cuando se atan.
-- Otro, con borrar la cuenta, y viene de la 0312: `delete_customer_account` quita los registros y luego las sesiones; el
-- cierre, al revés, por la cascada. Postgres corta a uno. En lo medido cae el borrado, que falla entero y se repite; el cierre
-- termina y no queda nada sonando.
--
-- LO QUE NO CUBRE: si solo se cierra UNA sesión y quedan otras, un registro sin sesión se queda (no se sabe de cuál es).
--
-- LOS QUE YA ESTÁN. Al aplicarla se van los registros sin sesión de cuentas que hoy no tienen ninguna: cierres de antes cuya
-- baja falló. Al volver a entrar, el aparato se registra otra vez.
--
-- EL TRIGGER VA EN `auth.sessions`. Supabase lo permite al rol `postgres` (github.com/orgs/supabase/discussions/34270 nombra
-- la tabla). Es de sentencia: una vez por cierre, no por sesión, y después del borrado en cascada de la 0312. Si fallara, el
-- cierre de sesión falla y se repite, igual que con esa cascada: no queda cerrado a medias.
--
-- ESPERAS. El trigger bloquea un instante las altas y bajas de sesiones. Espera 5 s como mucho; si no entra, falla (55P03),
-- no cambia nada y se repite el push.
--
-- Va después de la 0312. Idempotente.
-- Rollback: supabase/rollbacks/0315_a_signed_out_account_keeps_no_push.rollback.sql
-- ============================================================================

create or replace function public.drop_push_of_signed_out_accounts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key bigint;
begin
  -- Un cierre a la vez por cuenta, siempre en el mismo orden de candados. Va antes de mirar y en su propia sentencia: en
  -- READ COMMITTED cada una ve lo que ya está confirmado, así que quien esperó ve el cierre del otro.
  for v_key in
    select distinct hashtextextended('push_signed_out:' || e.user_id::text, 0)
      from ended_sessions e
     where exists (select 1 from public.push_subscriptions p where p.user_id = e.user_id and p.session_id is null)
        or exists (select 1 from public.push_devices d where d.user_id = e.user_id and d.session_id is null)
     order by 1
  loop
    perform pg_advisory_xact_lock(v_key);
  end loop;

  delete from public.push_subscriptions p
   where p.session_id is null
     and p.user_id in (select e.user_id from ended_sessions e)
     and not exists (select 1 from auth.sessions s where s.user_id = p.user_id);
  delete from public.push_devices d
   where d.session_id is null
     and d.user_id in (select e.user_id from ended_sessions e)
     and not exists (select 1 from auth.sessions s where s.user_id = d.user_id);
  return null;
end;
$$;

comment on function public.drop_push_of_signed_out_accounts() is
  'Trigger de auth.sessions: al cerrarse la última sesión de una cuenta borra sus registros de avisos sin session_id, los de antes de la 0312 (0315, CAX-B-009).';

-- Solo la llama el trigger, que no necesita este permiso.
revoke execute on function public.drop_push_of_signed_out_accounts() from public, anon, authenticated, service_role;

do $aplicar$
declare
  v_lock_timeout text := current_setting('lock_timeout');
  v_web  integer;
  v_apps integer;
begin
  perform set_config('lock_timeout', '5s', true);
  create or replace trigger trg_drop_push_of_signed_out_accounts
    after delete on auth.sessions
    referencing old table as ended_sessions
    for each statement execute function public.drop_push_of_signed_out_accounts();

  -- Con el trigger ya puesto nadie cierra sesión hasta que esto confirme: no se escapa ninguno entre medias.
  delete from public.push_subscriptions p
   where p.session_id is null and not exists (select 1 from auth.sessions s where s.user_id = p.user_id);
  get diagnostics v_web = row_count;
  delete from public.push_devices d
   where d.session_id is null and not exists (select 1 from auth.sessions s where s.user_id = d.user_id);
  get diagnostics v_apps = row_count;
  raise notice '0315: registros de cuentas sin sesión quitados: % de la web, % de las apps', v_web, v_apps;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$aplicar$;

do $check$
declare
  v_fn regprocedure := 'public.drop_push_of_signed_out_accounts()'::regprocedure;
begin
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'auth.sessions'::regclass and tgfoid = v_fn and not tgisinternal
                    and tgenabled = 'O' and tgoldtable = 'ended_sessions') then
    raise exception '0315: falta el trigger de auth.sessions';
  end if;
  if not (select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p where p.oid = v_fn) then
    raise exception '0315: la función no es SECURITY DEFINER con search_path vacío';
  end if;
  if has_function_privilege('anon', v_fn, 'execute') or has_function_privilege('authenticated', v_fn, 'execute') then
    raise exception '0315: un cliente puede ejecutar la función';
  end if;
end
$check$;
