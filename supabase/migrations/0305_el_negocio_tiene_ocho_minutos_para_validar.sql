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
-- =============================================================================

insert into public.app_settings (key, value)
values ('timers', '{"validationMinutes": 8}'::jsonb)
on conflict (key) do update
  set value = jsonb_set(public.app_settings.value, '{validationMinutes}', '8'::jsonb, true),
      updated_at = now();
