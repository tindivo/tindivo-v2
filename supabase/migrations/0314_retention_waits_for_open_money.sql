-- =============================================================================
-- 0314 · La purga por plazo espera a que el dinero esté cerrado
-- =============================================================================
--
-- CAX-BS-001 (Codex, versión final). Decide cuándo se borra evidencia de dinero: invariante 9, Jesús la revisa antes de
-- aplicarse fuera de local.
--
-- PROBLEMA. La 0285 contaba el plazo de un reclamo solo desde `created_at`. Uno de hace más de cinco años, aprobado hoy,
-- ya no está `pending` y ya venció: a las 04:45 perdía el motivo, la nota y la imagen, con su cargo todavía por cobrar.
-- El borrado en Storage no se deshace. El mismo hueco, en lo demás que purgan la 0284 y la 0285:
--   · `cash_settlements`: una disputa vieja resuelta hoy perdía sus notas esa noche.
--   · `reports`: ya contaba desde la resolución y la devolución, pero no miraba si el negocio seguía debiendo el cargo.
--
-- ARREGLO. El plazo no cambia; cambia desde cuándo se cuenta.
--   · `retention_refund_open(pedido, corte)`, nueva: ¿el pedido tiene una devolución (`refund_charge`) por cobrar, o cobrada
--     después del corte? Una comisión o un delivery no cuentan: no son el dinero que esa evidencia explica.
--   · `retention_fraud_claim_due`: lo más reciente entre `created_at` y `resolved_at`, y sin devolución abierta.
--   · `retention_report_due`: igual que antes, y sin devolución abierta.
--   · `anonymize_old_cash_settlement_notes`: solo liquidaciones cerradas, y lo más reciente entre `created_at`, la disputa,
--     la confirmación y la resolución.
-- Va por `order_id` porque `fraud_coverage_claims` no guarda su cargo; `resolve_fraud_claim`, `register_appeal_refund` y la
-- cancelación lo escriben siempre, y tiene índice.
--
-- A LA VEZ QUE SE RESUELVE. `fraud_claim_retention_apply` y `report_retention_apply` no cambian: bloquean la fila y después
-- preguntan si venció, en otra sentencia, así que ven el cargo que confirmó quien la tenía. Quien resuelve escribe estado y
-- cargo en la misma transacción. La de caja es un solo UPDATE: salta la fila bloqueada y Postgres vuelve a mirar la
-- condición sobre la versión nueva.
--
-- QUÉ NO CAMBIA: firmas, permisos, plazos, importes, estados ni fechas. Solo se conserva más; nada se borra antes.
-- LO YA BORRADO no vuelve. En producción la 0285 y esta entran en el mismo push.
--
-- Idempotente. Rollback: supabase/rollbacks/0314_retention_waits_for_open_money.rollback.sql
-- =============================================================================

create or replace function public.retention_refund_open(p_order_id uuid, p_cutoff timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.business_charges bc
    where bc.order_id = p_order_id
      and bc.charge_type = 'refund_charge'
      -- Sin fecha de cobro cuenta la de creación.
      and (bc.status <> 'settled' or coalesce(bc.settled_at, bc.created_at) >= p_cutoff)
  );
$$;

comment on function public.retention_refund_open(uuid, timestamptz) is
  '¿El pedido tiene una devolución en la deuda del negocio por cobrar, o cobrada después del corte? Mientras sea así, la purga no toca la evidencia de sus reclamos ni de sus reportes (0314).';

revoke execute on function public.retention_refund_open(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.retention_refund_open(uuid, timestamptz) to service_role;

create or replace function public.retention_fraud_claim_due(
  p_claim  public.fraud_coverage_claims,
  p_cutoff timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_cutoff is not null
     and p_claim.status <> 'pending'
     and greatest(p_claim.created_at, p_claim.resolved_at) < p_cutoff
     and (p_claim.reason is distinct from 'Dato eliminado'
          or p_claim.resolution_note is not null
          or public.retention_ref_is_path(p_claim.evidence_url))
     and not public.retention_refund_open(p_claim.order_id, p_cutoff);
$$;

revoke execute on function public.retention_fraud_claim_due(public.fraud_coverage_claims, timestamptz)
  from public, anon, authenticated;
grant execute on function public.retention_fraud_claim_due(public.fraud_coverage_claims, timestamptz)
  to service_role;

create or replace function public.retention_report_due(p_report public.reports, p_cutoff timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_cutoff is not null
     and not coalesce(
           p_report.status = 'open'
           or p_report.appeal_status in ('pending', 'in_review')
           or (p_report.appeal_status = 'approved' and p_report.refund_status = 'pending'),
           false)
     and greatest(p_report.created_at, p_report.resolved_at, p_report.refund_completed_at) < p_cutoff
     and (p_report.customer_phone is not null
          or p_report.description is not null
          or p_report.resolution_note is not null
          or p_report.customer_user_id is not null
          or public.retention_ref_is_path(p_report.evidence_url))
     and not public.retention_refund_open(p_report.order_id, p_cutoff);
$$;

revoke execute on function public.retention_report_due(public.reports, timestamptz) from public, anon, authenticated;
grant execute on function public.retention_report_due(public.reports, timestamptz) to service_role;

create or replace function public.anonymize_old_cash_settlement_notes(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz := public.retention_cash_cutoff();
  v_n      integer;
begin
  if v_cutoff is null then
    return 0;
  end if;
  update public.cash_settlements c set
    dispute_note = null,
    resolution_note = null
  where c.id in (
    select x.id from public.cash_settlements x
    where x.status in ('confirmed', 'resolved', 'auto_assumed_confirmed')
      and greatest(x.created_at, x.disputed_at, x.confirmed_at, x.resolved_at) < v_cutoff
      and (x.dispute_note is not null or x.resolution_note is not null)
    order by x.id
    limit least(greatest(coalesce(p_limit, 500), 1), 1000)
    for update skip locked
  );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

revoke execute on function public.anonymize_old_cash_settlement_notes(integer) from public, anon, authenticated;
grant execute on function public.anonymize_old_cash_settlement_notes(integer) to service_role;

do $check$
declare
  v_name text;
begin
  foreach v_name in array array[
    'retention_refund_open', 'retention_fraud_claim_due', 'retention_report_due',
    'anonymize_old_cash_settlement_notes'
  ] loop
    -- Una sola, SECURITY DEFINER, con search_path vacío y ejecutable solo por service_role.
    if (select count(*) from pg_proc
         where pronamespace = 'public'::regnamespace and proname = v_name) <> 1
       or not (select p.prosecdef and p.proconfig = array['search_path=""']
                      and not has_function_privilege('anon', p.oid, 'execute')
                      and not has_function_privilege('authenticated', p.oid, 'execute')
                      and has_function_privilege('service_role', p.oid, 'execute')
                 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name) then
      raise exception '0314: % no quedó como debe (una sola, SECURITY DEFINER, solo service_role)', v_name;
    end if;
  end loop;
end
$check$;
