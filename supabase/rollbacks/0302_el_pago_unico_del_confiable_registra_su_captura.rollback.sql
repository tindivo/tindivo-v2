-- Rollback de 0302: borra las cuatro funciones del pago único del cliente de confianza (captura, confirmación y rechazo).
-- No hay datos que migrar: las columnas de orders que usan son del prepago y se quedan, y las capturas ya subidas en payment-proofs no se borran.
-- Reabre: un pending_yape vuelve a no admitir captura. Sin CASCADE.
--
-- ORDEN: se NIEGA, sin cambiar nada, si `delivery_payment_proof_next_attempt` todavía es la de la 0306 (la reconoce
-- por su hint `proof_in_review`): la borraría, y el rollback de la 0306 la volvería a crear suelta. Primero se
-- revierte la 0306. Es una sola sentencia: si se niega no corre nada más.
DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.oid = to_regprocedure('public.delivery_payment_proof_next_attempt(uuid,uuid)')
                AND position('proof_in_review' IN p.prosrc) > 0) THEN
    RAISE EXCEPTION 'No se revierte la 0302: delivery_payment_proof_next_attempt todavía es la de la 0306. Revierte primero la 0306.'
      USING errcode = 'P0001';
  END IF;

  drop function if exists public.reject_delivery_payment_proof(uuid, uuid, int, text);
  drop function if exists public.confirm_delivery_payment(uuid, uuid);
  drop function if exists public.register_delivery_payment_proof(uuid, uuid, text);
  drop function if exists public.delivery_payment_proof_next_attempt(uuid, uuid);
END
$rollback$;
