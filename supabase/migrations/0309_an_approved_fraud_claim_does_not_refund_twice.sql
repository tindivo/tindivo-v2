-- =============================================================================
-- 0309 · Una cobertura de fraude aprobada no devuelve dos veces el mismo pedido
-- =============================================================================
--
-- CAX-006 (Codex, lote A R2, 2026-12-21). Decisión de Fable: `tindivo-auditorias/
-- 2026-12-20-version-final-r1/debate/decision-r3-base-fable.md` §2. Toca dinero: invariante 9,
-- la revisa Jesús antes de aplicarse.
--
-- POR QUÉ
--   La 0306 hizo que la devolución automática de una cancelación no se escriba si el pedido ya tiene
--   otro `refund_charge` (abre un `prepay_refund_review`). Eso cubría un solo orden. Al revés, con la
--   devolución automática ya registrada, `resolve_fraud_claim` (0124) aprobaba la reclamación y
--   escribía un segundo `refund_charge` sin mirar el primero; y leía el pedido sin bloquearlo, así que
--   tampoco se coordinaba con una cancelación en vuelo.
--
-- QUÉ CAMBIA (solo `resolve_fraud_claim`)
--   1 · Lo primero que bloquea es la fila del pedido, `FOR UPDATE`. Es el candado de las devoluciones
--       del pedido: lo tiene quien lo cancela (y con él corre el trigger de la 0306) y lo toma
--       `register_appeal_refund`. El `order_id` se lee antes sin bloquear y se vuelve a comprobar con
--       la reclamación ya bloqueada: si cambió, falla con `40001`.
--   2 · La regla: ningún escritor automático añade un `refund_charge` a un pedido que ya tiene uno.
--       Aprobar con una devolución ya registrada (automática, de una apelación o de otra cobertura) se
--       NIEGA: `P0001`, `hint = 'refund_already_registered'`. No escribe nada: la reclamación sigue
--       `pending`, no hay cargo ni reporte, y el admin decide (rechazarla, o pedir a Jesús un cargo
--       complementario a mano). Así `approved` sigue significando «cargado al negocio».
--       El mensaje no coincide con ningún patrón de `apps/api/lib/http/rpc-error.ts`: la API lo
--       devuelve como 422 `validation_error` con este texto.
--   3 · Exige READ COMMITTED (P0001, como la guarda de los rollbacks de la 0303 y la 0306): la
--       consulta de la devolución ya registrada necesita su propia instantánea. La API llama por
--       PostgREST, que usa el aislamiento por defecto de la base (READ COMMITTED).
--   Rechazar (`p_approve = false`) nunca lo frena la regla de la devolución, y repetir sobre una
--   reclamación ya resuelta sigue devolviendo la fila.
--
-- ORDEN DE CANDADOS (único, sin ciclos con la 0308)
--   orders (FOR UPDATE) → fraud_coverage_claims (FOR UPDATE) → INSERT en business_charges →
--   businesses (FOR NO KEY UPDATE, dentro del trigger de la 0308).
--   El pedido va antes que la reclamación porque borrar un pedido borra sus reclamaciones en cascada
--   (pedido → reclamación): al revés sería un ciclo.
--
-- QUÉ NO CAMBIA: la firma, SECURITY DEFINER, `search_path = ''`, los permisos (solo `service_role`),
-- los importes y a quién se carga. Ni la 0306, ni `register_appeal_refund` (DA-32), ni la ruta del admin.
-- No hay datos que migrar.
--
-- Idempotente: CREATE OR REPLACE sobre la firma viva (una sola fila en `pg_proc`).
-- Reversibilidad: NO se deshace; solo niega una segunda devolución (CAX-A2-004).
-- Rollback: supabase/rollbacks/0309_an_approved_fraud_claim_does_not_refund_twice.rollback.sql
-- =============================================================================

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
  v_order_id uuid;
BEGIN
  -- Exige READ COMMITTED, como la guarda de los rollbacks de la 0303 y la 0306: la consulta de la
  -- devolución ya registrada necesita su propia instantánea, tomada después de obtener el candado del
  -- pedido. En REPEATABLE READ usaría la del inicio de la transacción y no vería la devolución de quien
  -- canceló mientras se esperaba (solo la salvaría, por accidente, el 40001 del recálculo de la 0308).
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'No se resuelve: resolve_fraud_claim exige READ COMMITTED y la transacción está en %.',
      current_setting('transaction_isolation') USING errcode = 'P0001';
  END IF;

  -- De qué pedido es, todavía sin bloquear nada.
  SELECT c.order_id INTO v_order_id FROM public.fraud_coverage_claims c WHERE c.id = p_claim_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim no existe' USING errcode = 'P0002'; END IF;

  -- CAX-006 (Codex, lote A R2): primero la fila del pedido, FOR UPDATE. Es el candado de las
  -- devoluciones del pedido: lo tiene quien lo cancela (y con él corre el trigger de la 0306) y lo toma
  -- `register_appeal_refund`. Orden: pedido → reclamación → cargo → negocio (0308).
  SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;

  SELECT * INTO v_row FROM public.fraud_coverage_claims WHERE id = p_claim_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Claim no existe' USING errcode = 'P0002'; END IF;
  IF v_row.order_id IS DISTINCT FROM v_order_id THEN
    RAISE EXCEPTION 'La reclamación cambió de pedido mientras se resolvía; vuelve a intentarlo'
      USING errcode = '40001';
  END IF;
  IF v_row.status <> 'pending' THEN RETURN v_row; END IF;

  -- Una sola devolución por pedido. Con el pedido bloqueado, esta consulta ve todo lo confirmado:
  -- la devolución automática de una cancelación, la de una apelación u otra cobertura. Si ya hay una,
  -- no se carga otra y no se aprueba: la reclamación sigue pendiente para que el admin decida.
  IF p_approve AND v_order.business_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.business_charges bc
        WHERE bc.order_id = v_row.order_id AND bc.charge_type = 'refund_charge') THEN
    RAISE EXCEPTION 'Este pedido ya tiene una devolución registrada en la deuda del negocio. No se cargó otra: revisa el pedido y, si la reclamación ya no procede, recházala.'
      USING errcode = 'P0001', hint = 'refund_already_registered';
  END IF;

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
