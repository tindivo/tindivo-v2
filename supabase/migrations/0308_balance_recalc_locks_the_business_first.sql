-- =============================================================================
-- 0308 · El saldo del negocio bloquea su fila antes de sumar los cargos
-- =============================================================================
--
-- CAX-002 (Codex, lote A R1, 2026-12-20). Plan de Fable: `tindivo-auditorias/
-- 2026-12-20-version-final-r1/debate/plan-base-fable.md` §2. Toca dinero: invariante 9,
-- la revisa Jesús antes de aplicarse.
--
-- POR QUÉ
--   `recalc_business_balance` (0179) hacía en UNA sentencia
--   `UPDATE businesses SET balance_due = (SELECT SUM(...))`. En READ COMMITTED la subconsulta
--   se evalúa con la instantánea de la sentencia; si otra transacción tiene la fila del negocio,
--   el UPDATE espera y, al seguir, escribe la suma vieja. Dos cargos simultáneos de pedidos
--   distintos del mismo negocio (dos cancelaciones con devolución, por ejemplo) dejaban los dos
--   cargos en el libro y un `balance_due` que omitía uno hasta el siguiente recálculo. El libro
--   (`business_charges`) siempre estuvo bien; solo el saldo derivado se quedaba atrás.
--
-- QUÉ CAMBIA
--   1 · Antes de sumar, una sentencia aparte bloquea la fila del negocio con
--       `FOR NO KEY UPDATE`. El UPDATE siguiente es una sentencia nueva: su instantánea ya ve lo
--       que confirmó quien tenía el bloqueo. Tiene que ser `FOR NO KEY UPDATE` y no `FOR UPDATE`:
--       el INSERT del cargo toma `FOR KEY SHARE` sobre el negocio por la FK, y con `FOR UPDATE`
--       dos transacciones con `KEY SHARE` se esperarían una a otra (interbloqueo).
--       `FOR NO KEY UPDATE` es el mismo bloqueo que ya tomaba el UPDATE una sentencia después:
--       no cambia el orden de bloqueos.
--   2 · Reconciliación: recalcula con la misma fórmula los negocios cuyo `balance_due` no
--       coincide con la suma de sus cargos pendientes, y dice cuántos con un NOTICE. En la base
--       local son 0 (medido el 2026-12-20). En producción, contar antes con la consulta de solo
--       lectura del plan (§2).
--
-- ESPERAS Y ORDEN DE LA RECONCILIACIÓN (CAX-A-004, Codex, versión final)
--   Quien escribe un cargo toma cargos → negocio (el trigger); quien liquida, `settle_business_charges`
--   (0076), toma negocio → cargos. Bloquear antes los negocios o antes los cargos choca siempre con uno
--   de los dos. Por eso toma los cargos con un límite de 10 s y después los negocios SIN esperar:
--   primero la tabla, en el modo que necesita el UPDATE (el NOWAIT de un SELECT … FOR solo vale para
--   filas), y después sus filas. Nunca espera con el libro tomado, así que no hay interbloqueo. Si algo
--   no está libre, falla (55P03), no cambia nada y se repite el push, que sigue desde este archivo.
--   Mientras espera, las escrituras de cargos hacen cola: aplicarla fuera del horario de pedidos.
--
-- QUÉ NO CAMBIA: la firma (trigger sin argumentos), SECURITY DEFINER, `search_path = ''`, la
-- fórmula y el trigger `trg_business_charges_recalc_balance`, que no se toca. Permisos: solo
-- `service_role`, como el resto de funciones de trigger.
--
-- Idempotente: CREATE OR REPLACE y una reconciliación que no hace nada si todo cuadra.
-- Rollback: supabase/rollbacks/0308_balance_recalc_locks_the_business_first.rollback.sql
-- =============================================================================

CREATE OR REPLACE FUNCTION public.recalc_business_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_business_id uuid := COALESCE(NEW.business_id, OLD.business_id);
BEGIN
  -- CAX-002: serializa los recálculos del mismo negocio ANTES de sumar.
  PERFORM 1 FROM public.businesses b WHERE b.id = v_business_id FOR NO KEY UPDATE;

  UPDATE public.businesses b
     SET balance_due = COALESCE((
           SELECT SUM(bc.amount)
             FROM public.business_charges bc
            WHERE bc.business_id = v_business_id
              AND bc.status = 'pending'
         ), 0)
   WHERE b.id = v_business_id;
  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION public.recalc_business_balance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalc_business_balance() TO service_role;

-- Reconciliación: los saldos que ya se quedaron atrás (esperas y orden, en la cabecera).
DO $reconcile$
DECLARE
  v_ids uuid[];
  v_n int;
  v_lock_timeout text := current_setting('lock_timeout');
BEGIN
  -- La suma necesita su propia instantánea, tomada con el bloqueo ya conseguido.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION '0308: la reconciliación exige READ COMMITTED y la transacción está en %.',
      current_setting('transaction_isolation') USING errcode = 'P0001';
  END IF;
  -- Sin cargos nuevos mientras se recalcula: un asiento que entrara a mitad podría quedar fuera de
  -- la suma. SHARE ROW EXCLUSIVE deja leer y espera a las escrituras en curso, 10 s como mucho.
  PERFORM set_config('lock_timeout', '10s', true);
  LOCK TABLE public.business_charges IN SHARE ROW EXCLUSIVE MODE;

  -- NOWAIT, primero la tabla y luego las filas: con el libro bloqueado no se espera a nadie.
  LOCK TABLE public.businesses IN ROW EXCLUSIVE MODE NOWAIT;
  SELECT array_agg(x.id) INTO v_ids
    FROM (SELECT b.id
            FROM public.businesses b
           WHERE b.balance_due IS DISTINCT FROM COALESCE((
                   SELECT SUM(bc.amount)
                     FROM public.business_charges bc
                    WHERE bc.business_id = b.id
                      AND bc.status = 'pending'
                 ), 0)
             FOR NO KEY UPDATE OF b NOWAIT) x;

  UPDATE public.businesses b
     SET balance_due = COALESCE((
           SELECT SUM(bc.amount)
             FROM public.business_charges bc
            WHERE bc.business_id = b.id
              AND bc.status = 'pending'
         ), 0)
   WHERE b.id = ANY (v_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Se restaura al final: con el libro tomado, ninguna sentencia queda sin límite de espera.
  PERFORM set_config('lock_timeout', v_lock_timeout, true);
  RAISE NOTICE '0308: % negocio(s) con balance_due recalculado', v_n;
END
$reconcile$;
