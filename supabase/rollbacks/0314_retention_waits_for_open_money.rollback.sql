-- Rollback de 0314: la purga vuelve a contar como en la 0284 y la 0285.
--
-- QUÉ SE PIERDE: la protección. Desde la corrida siguiente (04:45 de Lima) se vuelven a borrar, sin vuelta, la nota y la
-- imagen de un reclamo viejo recién aprobado y las notas de una disputa de caja vieja recién resuelta (CAX-BS-001). Si el
-- motivo es un fallo de la purga, es más seguro pararla: quitar `cashRecordsYears` y `reportsMonths` de
-- `app_settings.data_retention` la deja sin tocar nada de esto.
--
-- No depende de la API ni de otra migración, y no cambia ningún dato.
-- Sin BEGIN/COMMIT: la CLI ya envuelve el archivo en su transacción, y uno propio la partiría.

-- Las tres, tal cual estaban (0285, 0285 y 0284).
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
  update public.cash_settlements cs set
    dispute_note = null,
    resolution_note = null
  where cs.id in (
    select x.id from public.cash_settlements x
    where x.created_at < v_cutoff
      and x.status <> 'disputed'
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
     and p_claim.created_at < p_cutoff
     and (p_claim.reason is distinct from 'Dato eliminado'
          or p_claim.resolution_note is not null
          or public.retention_ref_is_path(p_claim.evidence_url));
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
          or public.retention_ref_is_path(p_report.evidence_url));
$$;

revoke execute on function public.retention_report_due(public.reports, timestamptz) from public, anon, authenticated;
grant execute on function public.retention_report_due(public.reports, timestamptz) to service_role;

drop function if exists public.retention_refund_open(uuid, timestamptz);
