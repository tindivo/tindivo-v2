-- Rollback de 0310: `resolve_appeal` vuelve al cuerpo de la 0071 y `resolve_fraud_claim` al de la 0309. Mismas
-- firmas y mismos permisos.
--
-- REABRE CAX-006. Sin la 0310, NO se aprueban la cobertura de fraude y la apelación del mismo pedido, en ningún orden:
-- el negocio quedaría con dos devoluciones. La 0309 sola niega la cobertura si la devolución ya está registrada, pero
-- no si la apelación está aprobada y su reembolso pendiente, ni niega la apelación si la cobertura ya se aprobó.
-- Por debajo de la 0309 no se aprueba la cobertura ni siquiera después de registrar el reembolso: `resolve_fraud_claim`
-- ya no mira los cargos del pedido.
--
-- GUARDA: se NIEGA si queda una apelación aprobada con el reembolso pendiente: con una cobertura del mismo pedido
-- daría dos cargos. Registra primero esos reembolsos (con la 0310 puesta se puede) y reintenta. Bloquea `reports` en
-- modo EXCLUSIVE para esperar a las aprobaciones en curso y contarlas; si no entra en 10 s falla (55P03) sin cambiar
-- nada.
-- Lo que no cubre: una aprobación que quedó en cola detrás de ese bloqueo termina después del rollback. Por eso, al
-- acabar, vuelve a contar y registra el reembolso de lo que salga antes de resolver ninguna cobertura de ese pedido:
--   select id, order_id from public.reports where appeal_status = 'approved' and refund_status = 'pending';
-- Es una sola sentencia: si la guarda se niega no corre nada más.
--
-- `register_appeal_refund` NO SE REVIERTE, a propósito: se queda la de la 0310. El cuerpo anterior (0124) rechaza
-- todo reporte en `status = 'resolved'`, que es justo como `resolve_appeal` deja una apelación al aprobarla. Con él,
-- ningún reembolso de una apelación aprobada después del rollback se podría registrar: el dinero ya enviado al cliente
-- quedaría fuera del libro y, con la 0304 puesta, el cliente seguiría bloqueado.
--   · Los rollbacks de la 0309 a la 0302 no la tocan: sigue siendo la de la 0310 aunque se revierta todo. No depende
--     de ninguna de ellas (usa las mismas tablas que la de la 0124).
--   · Reaplicar la 0310 la vuelve a crear idéntica (CREATE OR REPLACE con el mismo cuerpo).
--
-- Lo que permanece: los cargos, las apelaciones y las reclamaciones ya escritos. No hay datos que deshacer.
DO $rollback$
DECLARE
  v_n int;
  v_ids text;
  v_lock_timeout text := current_setting('lock_timeout');
BEGIN
  -- El conteo necesita su propia instantánea, tomada con el bloqueo ya conseguido.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'No se revierte: este rollback exige READ COMMITTED y la transacción está en %.',
      current_setting('transaction_isolation') USING errcode = 'P0001';
  END IF;
  PERFORM set_config('lock_timeout', '10s', true);
  LOCK TABLE public.reports IN EXCLUSIVE MODE;
  PERFORM set_config('lock_timeout', v_lock_timeout, true);
  SELECT count(*), string_agg(id::text, ', ') INTO v_n, v_ids
    FROM public.reports
   WHERE appeal_status = 'approved' AND refund_status = 'pending';
  IF v_n > 0 THEN
    RAISE EXCEPTION 'No se revierte: % apelación(es) aprobada(s) con el reembolso pendiente (%). Registra primero esos reembolsos (con la 0310 puesta se puede) y reintenta.', v_n, v_ids
      USING errcode = 'P0001';
  END IF;

  EXECUTE $ddl$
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
$ddl$;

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
$ddl$;
END
$rollback$;
