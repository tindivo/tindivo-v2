-- ============================================================================
-- 0313 — la suscripción de avisos de la web termina con la sesión que la activó
-- ============================================================================
--
-- PROBLEMA (CAX-B-009, Codex, versión final). Al cerrar sesión, la web da de baja sus avisos con dos llamadas: el
-- DELETE a la API y `unsubscribe()` en el navegador. Si fallan las dos, el `/logout` sigue adelante y la fila queda
-- viva: ese navegador recibe los avisos de una cuenta que ya salió. Igual con «cerrar en todos los dispositivos».
--
-- ARREGLO. `push_subscriptions.session_id` apunta a la sesión de Supabase Auth con la que ese navegador activó sus
-- avisos, con borrado en cascada. `/logout` borra la fila de `auth.sessions` (la suya, o todas las de la cuenta con
-- `scope=global`), y con ella se va la suscripción, en la misma transacción y sin depender del navegador. `send-push`
-- no cambia: lee estas filas. La columna la escribe la API, sacándola del token ya verificado.
--
-- QUÉ NO CORTA
--   · Renovar el token: la fila de la sesión es la misma (solo cambia `refreshed_at`).
--   · Las suscripciones de antes: quedan con NULL y siguen recibiendo. Se atan solas la próxima vez que se abre la web,
--     cuando pregunta por la suya (`GET /push/subscriptions/me`).
--   · Las apps nativas: `push_devices` es otra tabla y no se toca.
--
-- PERMISOS. No añade ninguno: `anon` y `authenticated` siguen sin poder escribir la tabla (0307).
--
-- ESPERAS. La FK bloquea un instante las altas y bajas de sesiones y de suscripciones. Espera 5 s como mucho; si no
-- entra, falla (55P03), no cambia nada y se repite el push.
--
-- DESPLIEGUE. Va ANTES que la API nueva, que escribe la columna. La API anterior no la nombra y sigue igual.
--
-- Idempotente. Rollback: supabase/rollbacks/0313_a_web_push_subscription_ends_with_its_session.rollback.sql
-- ============================================================================

do $link$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '5s', true);
  alter table public.push_subscriptions
    add column if not exists session_id uuid
      constraint push_subscriptions_session_id_fkey references auth.sessions (id) on delete cascade;
  -- Sin él, cada cierre de sesión recorrería la tabla entera.
  create index if not exists push_subscriptions_session_id_idx
    on public.push_subscriptions (session_id) where session_id is not null;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$link$;

comment on column public.push_subscriptions.session_id is
  'Sesion de auth.sessions con la que ese navegador activo sus avisos. Al cerrarla (/logout) la fila se borra en cascada (0313, CAX-B-009). NULL = suscripcion anterior a la 0313: sigue recibiendo y se ata al abrir la web. La escribe solo la API, con el claim session_id del token verificado.';

do $check$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.push_subscriptions'::regclass
       and confrelid = 'auth.sessions'::regclass
       and contype = 'f' and confdeltype = 'c' and convalidated
  ) then
    raise exception '0313: push_subscriptions.session_id no se borra con su sesión';
  end if;
  if has_column_privilege('anon', 'public.push_subscriptions', 'session_id', 'insert, update')
     or has_column_privilege('authenticated', 'public.push_subscriptions', 'session_id', 'insert, update') then
    raise exception '0313: una sesión de usuario puede escribir push_subscriptions.session_id';
  end if;
end
$check$;
