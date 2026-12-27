-- Rollback de 0312: el registro de avisos (web y apps) deja de ir atado a su sesión.
--
-- ORDEN: primero la API anterior, después esto. La API nueva escribe `session_id`: sin la columna no puede activar los
-- avisos de la web ni registrar las apps. No hace falta para revertir la versión final: la 0312 no toca nada de la 0302 a
-- la 0311 y `scripts/version-final-recuperacion.mjs` la deja puesta.
--
-- QUÉ SE PIERDE: qué sesión hizo cada registro. No se borra ninguno: todos siguen recibiendo, y vuelve el fallo de
-- CAX-B-009 (cerrar sesión con las bajas fallidas deja los avisos puestos). Al reaplicar, se atan solos.
--
-- Espera 5 s como mucho; si no entra, falla (55P03) y no cambia nada.
-- Sin BEGIN/COMMIT: la CLI ya envuelve el archivo en su transacción, y uno propio la partiría.

drop function if exists public.register_push_device(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean, uuid
);
-- La de la 0268, tal cual.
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
  p_notifications_enabled boolean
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
    os_version, device_model, locale, timezone, notifications_enabled
  ) values (
    p_actor_user_id, p_install_id, p_platform, p_app, p_token, p_environment, p_app_version,
    p_os_version, p_device_model, p_locale, p_timezone, p_notifications_enabled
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
  uuid, text, text, text, text, text, text, text, text, text, text, boolean
) from public, anon, authenticated;
grant execute on function public.register_push_device(
  uuid, text, text, text, text, text, text, text, text, text, text, boolean
) to service_role;

do $unlink$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '5s', true);
  -- Se llevan la FK y el índice.
  alter table public.push_subscriptions drop column if exists session_id;
  alter table public.push_devices drop column if exists session_id;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$unlink$;
