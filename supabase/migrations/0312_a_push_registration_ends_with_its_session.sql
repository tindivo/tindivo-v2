-- ============================================================================
-- 0312 — el registro de avisos (web y apps) termina con la sesión que lo hizo
-- ============================================================================
--
-- PROBLEMA (CAX-B-009, Codex, versión final). Al cerrar sesión, la web da de baja sus avisos con dos llamadas: el
-- DELETE a la API y `unsubscribe()` en el navegador. Si fallan las dos, el `/logout` sigue adelante y la fila queda
-- viva: ese navegador recibe los avisos de una cuenta que ya salió. En las apps nativas, «cerrar en todos los
-- dispositivos» ni siquiera intentaba la baja de los demás: un teléfono perdido seguía recibiendo.
--
-- ARREGLO. `push_subscriptions.session_id` y `push_devices.session_id` apuntan a la sesión de Supabase Auth con la que
-- ese aparato activó sus avisos, con borrado en cascada. `/logout` borra la fila de `auth.sessions` (la suya, o todas
-- las de la cuenta con `scope=global`), y con ella se va el registro, en la misma transacción y sin depender del aparato.
-- `send-push` no cambia: lee estas filas. La columna la escribe la API, sacándola del token ya verificado.
--
-- QUÉ NO CORTA
--   · Renovar el token de la sesión: su fila es la misma (solo cambia `refreshed_at`).
--   · Que APNs o FCM cambien el token del aparato, o que se registre otra vez: el registro sigue atado a su sesión.
--   · Los registros de antes: quedan con NULL y siguen recibiendo. Se atan solos: la web, cuando se abre y pregunta por
--     el suyo (`GET /push/subscriptions/me`); las apps, en su siguiente registro (`PUT /push/devices/{installId}`).
--   · El cambio de cuenta en el mismo aparato: el registro pasa a la sesión de quien entró, así que cerrar tarde la de
--     quien salió no le quita los avisos.
--
-- `register_push_device` es la de la 0268 más `p_session_id`. Es opcional (NULL = no se ata): la API anterior la sigue
-- llamando con sus doce argumentos.
--
-- FK A `auth.sessions`. Supabase la permite en sus proyectos («Create foreign keys that reference tables in these
-- schemas», docs/guides/database/postgres/roles) y pide apuntar solo a la clave primaria, que es lo que se hace. El
-- borrado en cascada lo ejecuta el dueño de estas tablas, no el rol de Auth: no le hacen falta permisos. No hay triggers
-- de borrado en ellas que puedan hacer fallar un cierre de sesión, y las dos columnas llevan índice.
--
-- PERMISOS. No añade ninguno: `anon` y `authenticated` siguen sin poder escribir estas tablas (0268, 0307).
--
-- ESPERAS. Las FK bloquean un instante las altas y bajas de sesiones y de estos registros. Espera 5 s como mucho; si no
-- entra, falla (55P03), no cambia nada y se repite el push.
--
-- DESPLIEGUE. Va ANTES que la API nueva, que escribe la columna. La API anterior no la nombra y sigue igual.
--
-- Idempotente. Rollback: supabase/rollbacks/0312_a_push_registration_ends_with_its_session.rollback.sql
-- ============================================================================

do $link$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '5s', true);
  alter table public.push_subscriptions
    add column if not exists session_id uuid
      constraint push_subscriptions_session_id_fkey references auth.sessions (id) on delete cascade;
  alter table public.push_devices
    add column if not exists session_id uuid
      constraint push_devices_session_id_fkey references auth.sessions (id) on delete cascade;
  -- Sin ellos, cada cierre de sesión recorrería las tablas enteras.
  create index if not exists push_subscriptions_session_id_idx
    on public.push_subscriptions (session_id) where session_id is not null;
  create index if not exists push_devices_session_id_idx
    on public.push_devices (session_id) where session_id is not null;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$link$;

comment on column public.push_subscriptions.session_id is
  'Sesion de auth.sessions con la que ese navegador activo sus avisos. Al cerrarla (/logout) la fila se borra en cascada (0312, CAX-B-009). NULL = suscripcion anterior a la 0312: sigue recibiendo y se ata al abrir la web. La escribe solo la API, con el claim session_id del token verificado.';
comment on column public.push_devices.session_id is
  'Sesion de auth.sessions con la que se registro la app. Al cerrarla (/logout) la fila se borra en cascada (0312, CAX-B-009). NULL = registro anterior a la 0312: sigue recibiendo y se ata en el siguiente registro. La escribe solo register_push_device, con el claim session_id del token verificado.';

-- Con otra firma, `create or replace` dejaría las dos y PostgREST no sabría a cuál llamar.
drop function if exists public.register_push_device(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean
);
create or replace function public.register_push_device(
  p_actor_user_id         uuid,
  p_install_id            text,
  p_platform              text,
  p_app                   text,
  p_token                 text,
  p_environment           text,
  p_app_version           text,
  p_os_version            text,
  p_device_model          text,
  p_locale                text,
  p_timezone              text,
  p_notifications_enabled boolean,
  p_session_id            uuid default null
) returns public.push_devices
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted timestamptz;
  v_row     public.push_devices;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_token, 0));

  select u.deleted_at into v_deleted
  from public.users u
  where u.id = p_actor_user_id
  for share;
  if not found or v_deleted is not null then
    raise exception using errcode = 'P0001', message = 'account_deleted';
  end if;

  -- El installId es del primero que lo registra: conocerlo no basta para quedarse la fila.
  -- Se lee FOR UPDATE antes de tocar nada; si es de otro usuario, aborta sin cambios.
  perform 1
  from public.push_devices d
  where d.install_id = p_install_id and d.user_id <> p_actor_user_id
  for update;
  if found then
    raise exception using errcode = 'P0001', message = 'install_id_taken';
  end if;

  delete from public.push_devices d
  where d.token_sha256 = public.push_token_hash(p_token) and d.install_id <> p_install_id;

  insert into public.push_devices as d (
    user_id, install_id, platform, app, token, environment, app_version,
    os_version, device_model, locale, timezone, notifications_enabled, session_id
  ) values (
    p_actor_user_id, p_install_id, p_platform, p_app, p_token, p_environment, p_app_version,
    p_os_version, p_device_model, p_locale, p_timezone, p_notifications_enabled, p_session_id
  )
  on conflict (install_id) do update set
    platform              = excluded.platform,
    app                   = excluded.app,
    environment           = excluded.environment,
    app_version           = excluded.app_version,
    os_version            = excluded.os_version,
    device_model          = excluded.device_model,
    locale                = excluded.locale,
    timezone              = excluded.timezone,
    notifications_enabled = excluded.notifications_enabled,
    session_id            = excluded.session_id,
    last_seen_at          = now(),
    failure_count   = case when d.token is distinct from excluded.token then 0
                           else d.failure_count end,
    last_failed_at  = case when d.token is distinct from excluded.token then null
                           else d.last_failed_at end,
    disabled_at     = case when d.token is distinct from excluded.token then null
                           else d.disabled_at end,
    disabled_reason = case when d.token is distinct from excluded.token then null
                           else d.disabled_reason end,
    token                 = excluded.token
  where d.user_id = excluded.user_id
  returning d.* into v_row;

  -- Otro usuario insertó este installId entre la lectura y el insert (otro token, otro
  -- candado): el `where` impide pisar su fila y aquí se rechaza, deshaciendo todo.
  if not found then
    raise exception using errcode = 'P0001', message = 'install_id_taken';
  end if;

  return v_row;
end;
$$;

revoke execute on function public.register_push_device(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean, uuid
) from public, anon, authenticated;
grant execute on function public.register_push_device(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean, uuid
) to service_role;

do $check$
declare
  v_table text;
  v_fn regprocedure := 'public.register_push_device(uuid, text, text, text, text, text, text, text, text, text, text, boolean, uuid)'::regprocedure;
begin
  foreach v_table in array array['public.push_subscriptions', 'public.push_devices'] loop
    if not exists (
      select 1 from pg_constraint
       where conrelid = v_table::regclass
         and confrelid = 'auth.sessions'::regclass
         and contype = 'f' and confdeltype = 'c' and convalidated
    ) then
      raise exception '0312: %.session_id no se borra con su sesión', v_table;
    end if;
    if has_column_privilege('anon', v_table, 'session_id', 'insert, update')
       or has_column_privilege('authenticated', v_table, 'session_id', 'insert, update') then
      raise exception '0312: una sesión de usuario puede escribir %.session_id', v_table;
    end if;
  end loop;
  if (select count(*) from pg_proc
       where pronamespace = 'public'::regnamespace and proname = 'register_push_device') <> 1 then
    raise exception '0312: se esperaba UNA sola register_push_device';
  end if;
  if has_function_privilege('anon', v_fn, 'execute')
     or has_function_privilege('authenticated', v_fn, 'execute')
     or not has_function_privilege('service_role', v_fn, 'execute') then
    raise exception '0312: permisos de register_push_device incorrectos (solo service_role)';
  end if;
end
$check$;
