-- Rollback de 0317: la purga de cuentas borradas vuelve a la 0269, y la de por plazo, a la 0314.
--
-- QUÉ SE PIERDE: la protección. Desde la corrida siguiente (04:30 de Lima) se borra, sin vuelta, el comprobante de toda
-- cuenta borrada hace más de 90 días, aunque su devolución siga por cobrar o su reclamo, abierto. Si el motivo es un fallo de
-- la purga, es más seguro pararla (`Paused` en Inngest).
--
-- La API nueva funciona igual con esto. Va antes que el rollback de la 0314, que quita `retention_refund_open`.
-- No cambia ningún dato. Sin BEGIN/COMMIT: la CLI ya envuelve el archivo en su transacción, y uno propio la partiría.

-- Las cuatro, copia literal de la 0269 y la 0314.
create or replace function public.list_user_proof_objects(p_user_id uuid)
returns table (bucket_id text, name text)
language sql
security definer
set search_path = ''
stable
as $$
  select o.bucket_id, o.name
  from storage.objects o
  join public.users u on u.id = p_user_id and u.deleted_at is not null
  where o.bucket_id in ('payment-proofs', 'receipts')
    and (storage.foldername(o.name))[1] = p_user_id::text
  order by o.bucket_id, o.name;
$$;

revoke execute on function public.list_user_proof_objects(uuid)
  from public, anon, authenticated;
grant execute on function public.list_user_proof_objects(uuid) to service_role;

create or replace function public.finish_proof_purge(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    public.users%rowtype;
  v_check   text;
  v_orders  integer;
  v_reports integer;
begin
  select * into v_user from public.users where id = p_user_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'user_not_found';
  end if;

  if v_user.proofs_purged_at is not null then
    return jsonb_build_object('status', 'already_purged', 'orders', 0, 'reports', 0);
  end if;

  -- Mismas razones que el precheck del caso de uso, por si algo cambió entre uno y otro.
  v_check := public.proof_purge_precheck(p_user_id);
  if v_check <> 'ok' then
    raise exception using errcode = 'P0001', message = v_check;
  end if;

  if exists (
    select 1 from storage.objects o
    where o.bucket_id in ('payment-proofs', 'receipts')
      and (storage.foldername(o.name))[1] = p_user_id::text
  ) then
    raise exception using errcode = 'P0001', message = 'proof_objects_remain';
  end if;

  -- El guard de `reject_deleted_account` y `orders_proof_immutable` dejan pasar a esta
  -- transacción, solo para este usuario (mismo bypass que la 0259).
  perform set_config('tindivo.deleting_account', p_user_id::text, true);

  update public.orders
  set comprobante_prepago_url = null
  where customer_user_id = p_user_id
    and comprobante_prepago_url is not null
    and left(comprobante_prepago_url, 37) = p_user_id::text || '/'
    and length(comprobante_prepago_url) > 37;
  get diagnostics v_orders = row_count;

  update public.reports
  set evidence_url = null
  where evidence_url is not null
    and left(evidence_url, 37) = p_user_id::text || '/'
    and length(evidence_url) > 37;
  get diagnostics v_reports = row_count;

  update public.users set proofs_purged_at = now() where id = p_user_id;

  perform set_config('tindivo.deleting_account', '', true);

  return jsonb_build_object('status', 'purged', 'orders', v_orders, 'reports', v_reports);
end;
$$;

revoke execute on function public.finish_proof_purge(uuid)
  from public, anon, authenticated;
grant execute on function public.finish_proof_purge(uuid) to service_role;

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

drop function if exists public.proof_purge_kept(uuid);
drop function if exists public.retention_order_money_open(uuid, timestamptz);
drop function if exists public.retention_report_open(public.reports, timestamptz);
drop function if exists public.retention_fraud_claim_open(public.fraud_coverage_claims, timestamptz);
