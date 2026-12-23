-- Rollback de 0310: NO DESHACE NADA, a propósito (CAX-A2-004, Codex, versión final).
--
-- `resolve_appeal` y `resolve_fraud_claim` de la 0310 solo NIEGAN una segunda devolución del mismo pedido, y
-- `register_appeal_refund` registra la que ya salió. Volver a las anteriores (0071, 0309 y 0124) permitiría cargar dos
-- veces al negocio y dejaría reembolsos ya enviados sin poder registrarse. Conservarlas no estorba a ningún otro
-- rollback: usan las tablas de siempre, mantienen la firma y ninguno de los rollbacks de la 0309 a la 0302 las define.
--
-- Solo comprueba que las tres están y traen su protección; si falta alguna, falla. Un error en ellas se corrige con una
-- migración nueva, no volviendo atrás. No depende de cuántas apelaciones haya pendientes de reembolso.
DO $rollback$
DECLARE
  v_falta text;
BEGIN
  SELECT string_agg(f.firma, ', ' ORDER BY f.firma) INTO v_falta
    FROM (VALUES
           ('public.resolve_appeal(uuid,text,text)', 'refund_already_registered'),
           ('public.resolve_fraud_claim(uuid,uuid,boolean,text)', 'refund_already_registered'),
           ('public.resolve_fraud_claim(uuid,uuid,boolean,text)', 'appeal_refund_pending'),
           ('public.register_appeal_refund(uuid,numeric,text,uuid)', 'v_admin_user_id uuid := auth.uid()')
         ) AS f (firma, marca)
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                      WHERE p.oid = to_regprocedure(f.firma) AND position(f.marca IN p.prosrc) > 0);
  IF v_falta IS NOT NULL THEN
    RAISE EXCEPTION 'Rollback 0310: no se da por conservada la protección contra una segunda devolución, falta en: %', v_falta
      USING errcode = 'P0001';
  END IF;
  RAISE NOTICE 'Rollback 0310: no se deshace nada; se conserva la protección contra una segunda devolución';
END
$rollback$;
