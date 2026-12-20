-- Rollback de 0305: `timers.validationMinutes` vuelve a 5 (la semilla de 0006/0086).
-- Solo toca esa clave; los demás relojes no cambian.

update public.app_settings
set value = jsonb_set(value, '{validationMinutes}', '5'::jsonb, true),
    updated_at = now()
where key = 'timers';
