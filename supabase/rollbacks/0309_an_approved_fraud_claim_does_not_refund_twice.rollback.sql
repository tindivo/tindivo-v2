-- Rollback de 0309: `resolve_fraud_claim` vuelve al cuerpo de la 0124, byte a byte (sin el bloqueo
-- previo del pedido ni la negativa). Misma firma y mismos permisos (solo `service_role`).
-- Reabre CAX-006: aprobar una cobertura sobre un pedido que ya tiene una devolución vuelve a cargar una
-- segunda. Desde aquí NO se aprueba la cobertura de un pedido con apelación aprobada, ni siquiera después de registrar
-- su reembolso: `resolve_fraud_claim` ya no mira los cargos del pedido.
-- Lo que permanece: los cargos y las reclamaciones ya escritos. No hay datos que deshacer: la 0309 solo
-- se niega, nunca escribe un estado que este rollback tenga que limpiar.
--
-- ORDEN: se NIEGA, sin cambiar nada, si `resolve_fraud_claim` todavía es la de la 0310 (la reconoce por su hint
-- `appeal_refund_pending`): la pisaría y se perderían las dos negativas a la vez. Primero se revierte la 0310.
-- Es una sola sentencia: si se niega no corre nada más.
DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
              WHERE p.oid = to_regprocedure('public.resolve_fraud_claim(uuid,uuid,boolean,text)')
                AND position('appeal_refund_pending' IN p.prosrc) > 0) THEN
    RAISE EXCEPTION 'No se revierte la 0309: resolve_fraud_claim todavía es la de la 0310 y se perderían sus protecciones. Revierte primero la 0310.'
      USING errcode = 'P0001';
  END IF;

  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION public.resolve_fraud_claim(
  p_claim_id uuid,
  p_resolver uuid,
  p_approve boolean,
  p_note text DEFAULT NULL::text
) RETURNS public.fraud_coverage_claims
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_row public.fraud_coverage_claims;
  v_order public.orders;
BEGIN
  SELECT * INTO v_row FROM public.fraud_coverage_claims WHERE id = p_claim_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim no existe' USING errcode = 'P0002'; END IF;
  IF v_row.status <> 'pending' THEN RETURN v_row; END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_row.order_id;

  UPDATE public.fraud_coverage_claims
    SET status = (CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END)::public.fraud_claim_status,
        resolved_at = now(), resolved_by = p_resolver, resolution_note = p_note, updated_at = now()
  WHERE id = p_claim_id
  RETURNING * INTO v_row;

  IF p_approve THEN
    IF v_order.business_id IS NOT NULL THEN
      INSERT INTO public.business_charges (
        business_id, order_id, charge_type, amount, description, status
      ) VALUES (
        v_order.business_id,
        v_row.order_id,
        'refund_charge',
        v_row.amount,
        'Devolución por cobertura de fraude — ' || v_row.reason,
        'pending'
      );
      -- `balance_due` lo mantiene ahora el trigger de recálculo.
    END IF;
  END IF;

  RETURN v_row;
END $$;

REVOKE ALL ON FUNCTION public.resolve_fraud_claim(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_fraud_claim(uuid, uuid, boolean, text) TO service_role;
$ddl$;
END
$rollback$;
