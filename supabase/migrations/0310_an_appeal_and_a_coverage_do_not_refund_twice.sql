-- =============================================================================
-- 0310 · Una apelación y una cobertura no devuelven dos veces el mismo pedido
-- =============================================================================
--
-- CAX-006 (Codex, lote A R3, 2026-12-22) y DA-32, opción (d): la eligió Jesús el 2026-12-22. Toca dinero:
-- invariante 9, Jesús la revisa antes de aplicarse fuera de local.
--
-- POR QUÉ
--   1 · La 0309 niega una cobertura si el pedido ya tiene una devolución. Al revés no había guarda: con la cobertura
--       aprobada, la apelación del mismo pedido se podía aprobar y reembolsar.
--   2 · Una apelación aprobada con el reembolso pendiente no tiene cargo todavía, así que la 0309 no la veía.
--   3 · Ningún reembolso de apelación se podía registrar: `resolve_appeal` (0071) deja el reporte en `resolved` al
--       aprobar, y `register_appeal_refund` (0124) rechazaba todo lo que estuviera en `resolved`. El admin habría
--       enviado el dinero sin poder anotarlo ni cargarlo al negocio. Medido en local por PostgREST el 2026-12-22.
--
-- QUÉ CAMBIA
--   · `resolve_appeal`, solo a favor del cliente: bloquea el pedido y se NIEGA si ya tiene un `refund_charge`
--     (`P0001`, hint `refund_already_registered`). No escribe nada: la apelación sigue como estaba. Exige READ
--     COMMITTED, como la 0309. Resolver a favor del restaurante no cambia.
--   · `resolve_fraud_claim`: se NIEGA también si hay una apelación aprobada con el reembolso pendiente (`P0001`,
--     hint `appeal_refund_pending`). La reclamación sigue `pending`.
--   · `register_appeal_refund`: «ya completada» lo decide solo `refund_status`. NO se niega por otra devolución a
--     propósito: registra una transferencia que ya se hizo, y negarla la escondería del libro. La firma siempre el
--     admin de la sesión (`auth.uid()`), no el UUID que llegue en `p_admin_user_id` (CAX-A-003).
--
-- ORDEN DE CANDADOS
--   `resolve_appeal` y `register_appeal_refund`: reporte → pedido → (cargo → negocio, 0308).
--   `resolve_fraud_claim`: pedido → reclamación → cargo → negocio. Lee el reporte SIN bloquearlo: no hay ciclo.
--
-- QUÉ NO CAMBIA: firmas, SECURITY DEFINER, `search_path = ''`, permisos, importes ni a quién se carga. No hay datos
-- que migrar.
--
-- Idempotente: CREATE OR REPLACE sobre las firmas vivas.
-- Reversibilidad: NO se deshace. Las tres funciones solo niegan una segunda devolución o registran la que ya salió, y
-- así se quedan aunque se revierta todo lo demás (CAX-A2-004). Un fallo en ellas se corrige con otra migración.
-- Rollback: supabase/rollbacks/0310_an_appeal_and_a_coverage_do_not_refund_twice.rollback.sql
-- =============================================================================

CREATE OR REPLACE FUNCTION public.resolve_appeal(
  p_report_id uuid,
  p_resolution text,
  p_note text DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_report public.reports;
  v_admin_user_id uuid;
BEGIN
  v_admin_user_id := auth.uid();
  IF v_admin_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado' USING errcode = 'P0001';
  END IF;

  IF NOT public.current_user_has_role('admin') THEN
    RAISE EXCEPTION 'Acceso denegado: requiere rol admin' USING errcode = '42501';
  END IF;

  SELECT * INTO v_report FROM public.reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reporte no existe' USING errcode = 'P0002'; END IF;

  IF v_report.type <> 'rejected_proof_disputed' THEN
    RAISE EXCEPTION 'Solo se pueden resolver apelaciones de comprobante' USING errcode = 'P0001';
  END IF;

  IF v_report.appeal_status NOT IN ('pending', 'in_review') THEN
    RAISE EXCEPTION 'Esta apelación ya fue resuelta previamente' USING errcode = 'P0001';
  END IF;

  IF p_resolution = 'favor_cliente' THEN
    -- La consulta de la devolución necesita su propia instantánea, tomada con el pedido ya bloqueado (como en
    -- la 0309): en REPEATABLE READ no vería la que se confirmó mientras se esperaba.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'No se resuelve: resolve_appeal exige READ COMMITTED y la transacción está en %.',
        current_setting('transaction_isolation') USING errcode = 'P0001';
    END IF;

    -- CAX-006 (DA-32): la exclusividad se decide aquí, antes de que el admin envíe dinero. El candado es la fila
    -- del pedido, el mismo de las demás devoluciones. Orden: reporte → pedido, como `register_appeal_refund`.
    PERFORM 1 FROM public.orders WHERE id = v_report.order_id FOR UPDATE;
    IF EXISTS (
         SELECT 1 FROM public.business_charges bc
          WHERE bc.order_id = v_report.order_id AND bc.charge_type = 'refund_charge') THEN
      RAISE EXCEPTION 'Este pedido ya tiene una devolución registrada en la deuda del negocio. No se aprobó la apelación: no envíes otro pago y revisa primero esa devolución.'
        USING errcode = 'P0001', hint = 'refund_already_registered';
    END IF;

    UPDATE public.reports
    SET appeal_status = 'approved',
        refund_status = 'pending',
        resolution_note = COALESCE(p_note, 'Resuelto a favor del cliente'),
        resolved_by = v_admin_user_id,
        resolved_at = now(),
        status = 'resolved',
        updated_at = now()
    WHERE id = p_report_id;

    INSERT INTO public.order_event_log (order_id, event_type, actor_role, actor_user_id, data)
    VALUES (v_report.order_id, 'order.appeal_resolved', 'admin', v_admin_user_id,
      jsonb_build_object('resolution', 'favor_cliente', 'reportId', p_report_id));

  ELSIF p_resolution = 'favor_restaurante' THEN
    UPDATE public.reports
    SET appeal_status = 'rejected',
        resolution_note = COALESCE(p_note, 'Resuelto a favor del restaurante'),
        resolved_by = v_admin_user_id,
        resolved_at = now(),
        status = 'dismissed',
        updated_at = now()
    WHERE id = p_report_id;

    -- Strike automático: apelación perdida = intento de fraude (decisión de negocio)
    INSERT INTO public.customer_incidents (
      order_id, customer_user_id, customer_phone,
      incident_type, description, reported_by, reported_by_role,
      is_strike, reviewed_at, reviewed_by, review_result
    ) VALUES (
      v_report.order_id, v_report.customer_user_id, v_report.customer_phone,
      'fraud_attempt',
      'Apelación de comprobante rechazada — pago no verificado por el restaurante',
      v_admin_user_id, 'system',
      true, now(), v_admin_user_id, 'confirmed'
    );

    INSERT INTO public.order_event_log (order_id, event_type, actor_role, actor_user_id, data)
    VALUES (v_report.order_id, 'order.appeal_resolved', 'admin', v_admin_user_id,
      jsonb_build_object('resolution', 'favor_restaurante', 'reportId', p_report_id, 'strike', true));

  ELSE
    RAISE EXCEPTION 'Resolución inválida. Usar favor_cliente o favor_restaurante' USING errcode = 'P0001';
  END IF;

  RETURN jsonb_build_object('ok', true, 'resolution', p_resolution);
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_appeal(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_appeal(uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.register_appeal_refund(
  p_report_id uuid,
  p_amount numeric,
  p_refund_proof_path text,
  p_admin_user_id uuid
) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_report public.reports;
  v_order public.orders;
  v_expected_amount numeric;
  -- CAX-A-003 (Codex, versión final): quien registra es el de la sesión. `p_admin_user_id` se conserva por la firma y
  -- no se usa; tampoco se rechaza si no coincide, porque el dinero ya salió y negarlo lo escondería del libro.
  v_admin_user_id uuid := auth.uid();
BEGIN
  IF v_admin_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado' USING errcode = 'P0001';
  END IF;

  IF NOT public.current_user_has_role('admin') THEN
    RAISE EXCEPTION 'Acceso denegado: requiere rol admin' USING errcode = '42501';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Monto inválido' USING errcode = 'P0001';
  END IF;

  IF p_refund_proof_path IS NULL OR trim(p_refund_proof_path) = '' THEN
    RAISE EXCEPTION 'Debe adjuntar la captura del Yape/Plin enviado al cliente' USING errcode = 'P0001';
  END IF;

  SELECT * INTO v_report FROM public.reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reporte no encontrado' USING errcode = 'P0002';
  END IF;

  IF v_report.type <> 'rejected_proof_disputed' THEN
    RAISE EXCEPTION 'El reporte no es una apelación' USING errcode = 'P0001';
  END IF;

  -- Solo `refund_status` dice si ya se registró. `status = 'resolved'` lo pone `resolve_appeal` al APROBAR, así que
  -- mirarlo aquí impedía registrar cualquier reembolso.
  IF v_report.refund_status = 'completed' THEN
    RAISE EXCEPTION 'La devolución de este reporte ya fue completada' USING errcode = 'P0001';
  END IF;

  IF v_report.appeal_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Este reporte no está aprobado o ya fue reembolsado' USING errcode = 'P0001';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = v_report.order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pedido asociado no existe' USING errcode = 'P0002'; END IF;

  v_expected_amount := COALESCE(v_order.order_amount, 0) + COALESCE(v_order.delivery_fee, 0);
  IF v_expected_amount <= 0 THEN
    RAISE EXCEPTION 'El pedido no cuenta con un monto reembolsable válido' USING errcode = 'P0001';
  END IF;

  IF p_amount <> v_expected_amount THEN
    RAISE EXCEPTION 'El monto expresado (S/ %) no coincide con el total del pedido (S/ %)', p_amount, v_expected_amount
      USING errcode = 'P0001';
  END IF;

  UPDATE public.reports
  SET refund_status = 'completed',
      refund_proof_path = p_refund_proof_path,
      refund_amount = p_amount,
      refund_completed_at = now(),
      updated_at = now()
  WHERE id = p_report_id;

  IF v_report.business_id IS NOT NULL THEN
    INSERT INTO public.business_charges (
      business_id, order_id, report_id, charge_type, amount, description
    ) VALUES (
      v_report.business_id,
      v_report.order_id,
      p_report_id,
      'refund_charge',
      p_amount,
      'Devolución por apelación aprobada — comprobante rechazado erróneamente'
    );
    -- `balance_due` lo mantiene ahora el trigger de recálculo.
  END IF;

  INSERT INTO public.order_event_log (order_id, event_type, actor_role, actor_user_id, data)
  VALUES (v_report.order_id, 'order.refund_registered', 'admin', v_admin_user_id,
    jsonb_build_object('reportId', p_report_id, 'amount', p_amount, 'proofPath', p_refund_proof_path));

  RETURN jsonb_build_object(
    'ok', true,
    'reportId', p_report_id,
    'refundAmount', p_amount,
    'refundStatus', 'completed'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_appeal_refund(uuid, numeric, text, uuid)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.register_appeal_refund(uuid, numeric, text, uuid)
  TO authenticated;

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

  -- CAX-006 (DA-32): una apelación aprobada con el reembolso pendiente es dinero que está saliendo. Aún no tiene
  -- cargo, pero lo tendrá: aprobar la cobertura ahora dejaría dos. `resolve_appeal` aprueba con este mismo pedido
  -- bloqueado, así que aquí ya se ve.
  IF p_approve AND EXISTS (
       SELECT 1 FROM public.reports r
        WHERE r.order_id = v_row.order_id AND r.type = 'rejected_proof_disputed'
          AND r.appeal_status = 'approved' AND r.refund_status = 'pending') THEN
    RAISE EXCEPTION 'Este pedido tiene una apelación aprobada con el reembolso pendiente. No se aprobó la cobertura, porque se le cargaría dos veces al negocio: registra primero ese reembolso.'
      USING errcode = 'P0001', hint = 'appeal_refund_pending';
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
