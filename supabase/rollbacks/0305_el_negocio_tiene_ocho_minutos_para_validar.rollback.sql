-- Rollback de 0305: `timers.validationMinutes` vuelve a como estaba antes de la 0305, no al 5 de la semilla.
-- Solo toca esa clave (y la fila `timers` si la creó la 0305); los demás relojes no cambian.
--
-- CONFIGURACIÓN (CAX-004): la 0305 guardó en `public.migration_preimages` si existía la fila `timers` y si
-- existía la clave, con su valor.
--   · Sin preimagen (base migrada antes de esta corrección) → NOTICE y no se toca nada.
--   · Si el valor actual ya no es 8, alguien lo cambió después de la 0305 → NOTICE y no se pisa. Se mira con la
--     fila bloqueada: si la están cambiando en ese momento, espera (CAX-A2-003), como mucho 10 s; después falla sin
--     cambiar nada.
--   · Si la clave existía → vuelve al valor guardado.
--   · Si no existía → se quita la clave; y si la fila `timers` tampoco existía y queda `{}`, se borra.
-- Al final se borran sus filas de preimagen. Idempotente: la segunda corrida no encuentra preimagen.

DO $preimage$
DECLARE
  v_row_existed boolean;
  v_key_existed boolean;
  v_prev jsonb;
  v_now jsonb;
  v_lock_timeout text := current_setting('lock_timeout');
BEGIN
  IF to_regclass('public.migration_preimages') IS NULL THEN
    RAISE NOTICE '0305 rollback: no hay tabla migration_preimages; timers no se toca';
    RETURN;
  END IF;

  SELECT p.existed INTO v_row_existed
    FROM public.migration_preimages p
   WHERE p.migration = '0305' AND p.item = 'app_settings.timers';
  SELECT p.existed, p.value INTO v_key_existed, v_prev
    FROM public.migration_preimages p
   WHERE p.migration = '0305' AND p.item = 'app_settings.timers.validationMinutes';

  IF v_row_existed IS NULL OR v_key_existed IS NULL THEN
    RAISE NOTICE '0305 rollback: sin preimagen; timers.validationMinutes no se toca';
  ELSE
    -- Con tope: al revertirlo todo, `orders` ya está bloqueada (0306) y los pedidos hacen cola detrás de esta espera.
    PERFORM set_config('lock_timeout', '10s', true);
    SELECT s.value -> 'validationMinutes' INTO v_now FROM public.app_settings s WHERE s.key = 'timers' FOR UPDATE;
    PERFORM set_config('lock_timeout', v_lock_timeout, true);
    IF v_now IS DISTINCT FROM '8'::jsonb THEN
      RAISE NOTICE '0305 rollback: timers.validationMinutes vale % (no 8): alguien lo cambió después; no se pisa', v_now;
    ELSIF v_key_existed THEN
      UPDATE public.app_settings
         SET value = jsonb_set(value, '{validationMinutes}', v_prev, true),
             updated_at = now()
       WHERE key = 'timers';
    ELSE
      UPDATE public.app_settings
         SET value = value - 'validationMinutes',
             updated_at = now()
       WHERE key = 'timers';
      IF NOT v_row_existed THEN
        DELETE FROM public.app_settings WHERE key = 'timers' AND value = '{}'::jsonb;
      END IF;
    END IF;
  END IF;

  DELETE FROM public.migration_preimages WHERE migration = '0305';
END
$preimage$;
