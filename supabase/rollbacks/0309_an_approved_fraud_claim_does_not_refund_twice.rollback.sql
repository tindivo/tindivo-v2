-- Rollback de 0309: NO DESHACE NADA, a propósito (CAX-A2-004, Codex, versión final).
--
-- La 0309 solo hace que `resolve_fraud_claim` se NIEGUE si el pedido ya tiene una devolución. La anterior (0124) volvería
-- a cargar una segunda. Se queda la que esté: la de la 0310, que añade otra negativa, o la de la 0309.
-- Solo comprueba que la función trae la protección; si falta, falla. Un error en ella se corrige con una migración nueva.
DO $rollback$
DECLARE
  v_falta text;
BEGIN
  SELECT string_agg(f.firma, ', ' ORDER BY f.firma) INTO v_falta
    FROM (VALUES
           ('public.resolve_fraud_claim(uuid,uuid,boolean,text)', 'refund_already_registered')
         ) AS f (firma, marca)
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                      WHERE p.oid = to_regprocedure(f.firma) AND position(f.marca IN p.prosrc) > 0);
  IF v_falta IS NOT NULL THEN
    RAISE EXCEPTION 'Rollback 0309: no se da por conservada la protección contra una segunda devolución, falta en: %', v_falta
      USING errcode = 'P0001';
  END IF;
  RAISE NOTICE 'Rollback 0309: no se deshace nada; se conserva la protección contra una segunda devolución';
END
$rollback$;
