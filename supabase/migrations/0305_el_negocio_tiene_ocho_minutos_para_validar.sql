-- =============================================================================
-- 0305 · El negocio tiene 8 minutos para validar a un cliente nuevo.
--
-- Decisión de Jesús (2026-12-05): `timers.validationMinutes` pasa de 5 a 8. Hasta hoy
-- solo estaba en staging, cambiado a mano; la semilla (0006, 0086) dice 5 y ninguna
-- migración lo subía, así que producción y cualquier base nueva seguían en 5.
--
-- Solo toca esa clave del JSON de `timers` (jsonb_set): los demás relojes se quedan como
-- estén en cada base. Los respaldos `coalesce(…, 5)` de 0174/0220/0287 no cambian: solo
-- aplican si falta la clave.
--
-- Idempotente: fijar 8 dos veces da lo mismo. Si la fila `timers` no existiera, se crea
-- con esta sola clave (el resto lo cubren los respaldos).
-- Rollback: supabase/rollbacks/0305_el_negocio_tiene_ocho_minutos_para_validar.rollback.sql
--
-- PREIMÁGENES (CAX-004, Codex lote A R1): antes del cambio guarda en `public.migration_preimages`
-- (tabla de la 0304) si existía la fila `timers` y si existía la clave `validationMinutes`, con su
-- valor. El rollback restaura eso, no el 5 de la semilla. ON CONFLICT DO NOTHING: re-ejecutar no
-- pisa la preimagen. Antes bloquea `app_settings` contra escrituras, como la 0304: si alguien está
-- cambiando o creando la fila `timers`, se guarda lo que quedó (CAX-A2-003, CAX-A-005). Espera 10 s
-- como mucho; si no entra, falla (55P03) sin cambiar nada y se repite el push.
-- =============================================================================

do $lock$
declare
  v_lock_timeout text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout', '10s', true);
  lock table public.app_settings in share row exclusive mode;
  perform set_config('lock_timeout', v_lock_timeout, true);
end
$lock$;

insert into public.migration_preimages (migration, item, existed, value)
select '0305', 'app_settings.timers', s.key is not null, null
  from (select 1) as uno
  left join public.app_settings s on s.key = 'timers'
on conflict (migration, item) do nothing;

insert into public.migration_preimages (migration, item, existed, value)
select '0305', 'app_settings.timers.validationMinutes',
       coalesce(s.value ? 'validationMinutes', false), s.value -> 'validationMinutes'
  from (select 1) as uno
  left join public.app_settings s on s.key = 'timers'
on conflict (migration, item) do nothing;

insert into public.app_settings (key, value)
values ('timers', '{"validationMinutes": 8}'::jsonb)
on conflict (key) do update
  set value = jsonb_set(public.app_settings.value, '{validationMinutes}', '8'::jsonb, true),
      updated_at = now();
