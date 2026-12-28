-- =============================================================================
-- 0317 · El comprobante de una cuenta borrada espera a que se cierre su dinero
-- =============================================================================
--
-- H1 de la revisión de la versión final; opción A, elegida por Jesús el 2026-12-28. Decide cuándo se borra evidencia de
-- dinero: invariante 9, Jesús la revisa antes de aplicarse fuera de local.
--
-- PROBLEMA. La 0269 borra los comprobantes de una cuenta a los 90 días de borrarla, sin mirar el dinero. Si el negocio
-- todavía debe la devolución de ese pedido, o hay un reclamo sin resolver, se va la única prueba de que el cliente pagó.
-- El borrado en Storage no se deshace.
--
-- REGLA. Las capturas de un pedido se borran 90 días (`proofRetentionDays`) después de lo ÚLTIMO que pase: borrar la
-- cuenta, cerrar el reclamo o cobrar la devolución. Mientras algo siga abierto, no se borra.
--   · Los 90 días tras el cierre son el mismo plazo, y no cero, porque un cierre equivocado se puede corregir y un archivo
--     borrado, no.
--   · Si no se cierra nunca, no se borra nunca. No hay tope: se ve en `waiting` del resumen de cada corrida y en la consulta
--     mensual de `Docs/operacion/retencion-de-datos.md`, y lo cierra una persona.
--
-- QUÉ REPORTES CUENTAN: una devolución o un reclamo, que es lo que dice la política de privacidad. No cuentan `no_show` (nace
-- solo con cada falta y puede quedarse abierto para siempre) ni `strike_reactivation` (pide levantar un bloqueo). Todos los
-- demás, sí, también uno que se añada mañana: en duda, se conserva. Si además se debe una devolución, retiene ella. Este
-- filtro es solo de esta purga: la de por plazo (0314) sigue esperando a cualquier reporte abierto.
--
-- TODAS LAS CAPTURAS DE ESE PEDIDO (Jesús, 2026-12-28). El pedido solo nombra la última, y la disputa puede ser por la primera.
-- Se quedan todas las de su carpeta (`<cliente>/<pedido>/…`), también una subida que no llegó a registrarse, y las que nombran
-- él, sus reportes o sus reclamos aunque estén en otra carpeta. La evidencia de un reporte abierto que ya no tiene pedido se
-- queda sola.
--
-- NADA MÁS. A los 90 días de borrar la cuenta se va el resto, como hasta ahora: las capturas de los demás pedidos y `receipts`.
-- La cuenta sigue pendiente y se vuelve a mirar cada noche.
--
-- UNA SOLA DEFINICIÓN DE «ABIERTO». La 0314 la tenía dentro de `retention_report_due` y `retention_fraud_claim_due`. Sale a
-- `retention_report_open` y `retention_fraud_claim_open`; esas dos la usan sin cambiar lo que responden, y la purga de
-- cuentas borradas también, con su propio plazo.
--
-- A LA VEZ QUE SE ABRE UN RECLAMO. La lista de archivos se lee antes de borrarlos. Un reclamo creado en esos segundos llega
-- tarde, como el de un minuto después: el archivo se va, y también su referencia, porque solo se conserva la de un archivo
-- que existe. Lo ya abierto no tiene ese hueco: al resolverse pasa de pendiente a recién cerrado en una sola transacción.
--
-- QUÉ NO CAMBIA: la 0269, su plazo, sus firmas ni sus permisos; importes, estados, cargos ni fechas. Nada se borra antes.
-- LO YA BORRADO no vuelve.
--
-- ORDEN: antes que la API. Con la API anterior, una cuenta en espera sale como fallida en el resumen; no borra de más.
--
-- Idempotente. Rollback: supabase/rollbacks/0317_a_deleted_accounts_proof_waits_for_open_money.rollback.sql
-- =============================================================================

create or replace function public.retention_report_open(p_report public.reports, p_cutoff timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
           p_report.status = 'open'
           or p_report.appeal_status in ('pending', 'in_review')
           or (p_report.appeal_status = 'approved' and p_report.refund_status = 'pending'),
           false)
      or greatest(p_report.created_at, p_report.resolved_at, p_report.refund_completed_at) >= p_cutoff
      or public.retention_refund_open(p_report.order_id, p_cutoff);
$$;

create or replace function public.retention_fraud_claim_open(
  p_claim  public.fraud_coverage_claims,
  p_cutoff timestamptz
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_claim.status = 'pending'
      or greatest(p_claim.created_at, p_claim.resolved_at) >= p_cutoff
      or public.retention_refund_open(p_claim.order_id, p_cutoff);
$$;

create or replace function public.retention_order_money_open(p_order_id uuid, p_cutoff timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.retention_refund_open(p_order_id, p_cutoff)
      or exists (select 1 from public.reports r
                  where r.order_id = p_order_id
                    and r.type not in ('no_show', 'strike_reactivation')
                    and public.retention_report_open(r, p_cutoff))
      or exists (select 1 from public.fraud_coverage_claims c
                  where c.order_id = p_order_id and public.retention_fraud_claim_open(c, p_cutoff));
$$;

comment on function public.retention_order_money_open(uuid, timestamptz) is
  '¿El pedido tiene una devolución o un reclamo abierto, o cerrado después del corte? «Abierto» es lo de la purga por plazo (0314); una falta o una reactivación no cuentan (0317).';

-- Las dos de la 0314, con la condición ya fuera. Responden lo mismo.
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
     and (p_claim.reason is distinct from 'Dato eliminado'
          or p_claim.resolution_note is not null
          or public.retention_ref_is_path(p_claim.evidence_url))
     and not public.retention_fraud_claim_open(p_claim, p_cutoff);
$$;

create or replace function public.retention_report_due(p_report public.reports, p_cutoff timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_cutoff is not null
     and (p_report.customer_phone is not null
          or p_report.description is not null
          or p_report.resolution_note is not null
          or p_report.customer_user_id is not null
          or public.retention_ref_is_path(p_report.evidence_url))
     and not public.retention_report_open(p_report, p_cutoff);
$$;

-- ── Qué archivos de la cuenta se quedan ─────────────────────────────────────
-- Solo la llaman las dos de abajo, con el precheck en `ok`: ahí el plazo ya es un entero válido. Con otro valor, el cast
-- falla y no se borra nada.
create or replace function public.proof_purge_kept(p_user_id uuid)
returns table (name text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz;
begin
  select now() - make_interval(days => (s.value ->> 'proofRetentionDays')::integer) into strict v_cutoff
  from public.app_settings s
  where s.key = 'account_deletion';

  return query
  with abiertos as (
    select ord.id::text as carpeta, ord.comprobante_prepago_url as ref
      from public.orders ord
     where ord.customer_user_id = p_user_id
       and public.retention_order_money_open(ord.id, v_cutoff)
  ), nombradas as (
    select a.ref from abiertos a
    union all
    select r.evidence_url
      from public.reports r
     where left(r.evidence_url, 37) = p_user_id::text || '/'
       and ((r.type not in ('no_show', 'strike_reactivation') and public.retention_report_open(r, v_cutoff))
            or public.retention_order_money_open(r.order_id, v_cutoff))
    union all
    select c.evidence_url
      from public.fraud_coverage_claims c
     where left(c.evidence_url, 37) = p_user_id::text || '/'
       and public.retention_order_money_open(c.order_id, v_cutoff)
  )
  select o.name
  from storage.objects o
  where o.bucket_id = 'payment-proofs'
    and (storage.foldername(o.name))[1] = p_user_id::text
    and ((storage.foldername(o.name))[2] in (select a.carpeta from abiertos a)
         or o.name in (select n.ref from nombradas n));
end;
$$;

comment on function public.proof_purge_kept(uuid) is
  'Capturas de una cuenta borrada que la purga no toca todavía: todas las del pedido con dinero abierto (0317).';

-- Los que hay que borrar: antes, todos los de la cuenta.
create or replace function public.list_user_proof_objects(p_user_id uuid)
returns table (bucket_id text, name text)
language plpgsql
security definer
set search_path = ''
stable
as $$
begin
  if public.proof_purge_precheck(p_user_id) <> 'ok' then
    return;
  end if;
  return query
  select o.bucket_id, o.name
  from storage.objects o
  where o.bucket_id in ('payment-proofs', 'receipts')
    and (storage.foldername(o.name))[1] = p_user_id::text
    and not (o.bucket_id = 'payment-proofs'
             and o.name in (select k.name from public.proof_purge_kept(p_user_id) k))
  order by o.bucket_id, o.name;
end;
$$;

create or replace function public.finish_proof_purge(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user    public.users%rowtype;
  v_check   text;
  v_kept    text[];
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

  -- Una sola mirada para todo lo de abajo.
  v_kept := array(select k.name from public.proof_purge_kept(p_user_id) k);

  if exists (
    select 1 from storage.objects o
    where o.bucket_id in ('payment-proofs', 'receipts')
      and (storage.foldername(o.name))[1] = p_user_id::text
      and not (o.bucket_id = 'payment-proofs' and o.name = any (v_kept))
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
    and length(comprobante_prepago_url) > 37
    and comprobante_prepago_url <> all (v_kept);
  get diagnostics v_orders = row_count;

  update public.reports
  set evidence_url = null
  where evidence_url is not null
    and left(evidence_url, 37) = p_user_id::text || '/'
    and length(evidence_url) > 37
    and evidence_url <> all (v_kept);
  get diagnostics v_reports = row_count;

  -- Con algo en espera la cuenta no se cierra: vuelve a salir en la lista de mañana.
  if cardinality(v_kept) = 0 then
    update public.users set proofs_purged_at = now() where id = p_user_id;
  end if;

  perform set_config('tindivo.deleting_account', '', true);

  return jsonb_build_object(
    'status', case when cardinality(v_kept) = 0 then 'purged' else 'waiting' end,
    'orders', v_orders, 'reports', v_reports);
end;
$$;

revoke execute on function
  public.retention_report_open(public.reports, timestamptz),
  public.retention_fraud_claim_open(public.fraud_coverage_claims, timestamptz),
  public.retention_order_money_open(uuid, timestamptz),
  public.retention_fraud_claim_due(public.fraud_coverage_claims, timestamptz),
  public.retention_report_due(public.reports, timestamptz),
  public.proof_purge_kept(uuid),
  public.list_user_proof_objects(uuid),
  public.finish_proof_purge(uuid)
  from public, anon, authenticated;
grant execute on function
  public.retention_report_open(public.reports, timestamptz),
  public.retention_fraud_claim_open(public.fraud_coverage_claims, timestamptz),
  public.retention_order_money_open(uuid, timestamptz),
  public.retention_fraud_claim_due(public.fraud_coverage_claims, timestamptz),
  public.retention_report_due(public.reports, timestamptz),
  public.proof_purge_kept(uuid),
  public.list_user_proof_objects(uuid),
  public.finish_proof_purge(uuid)
  to service_role;

do $check$
declare
  v_name text;
begin
  foreach v_name in array array[
    'retention_report_open', 'retention_fraud_claim_open', 'retention_order_money_open', 'retention_fraud_claim_due',
    'retention_report_due', 'proof_purge_kept', 'list_user_proof_objects', 'finish_proof_purge'
  ] loop
    -- Una sola, SECURITY DEFINER, con search_path vacío y ejecutable solo por service_role.
    if (select count(*) from pg_proc
         where pronamespace = 'public'::regnamespace and proname = v_name) <> 1
       or not (select p.prosecdef and p.proconfig = array['search_path=""']
                      and not has_function_privilege('anon', p.oid, 'execute')
                      and not has_function_privilege('authenticated', p.oid, 'execute')
                      and has_function_privilege('service_role', p.oid, 'execute')
                 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = v_name) then
      raise exception '0317: % no quedó como debe (una sola, SECURITY DEFINER, solo service_role)', v_name;
    end if;
  end loop;
end
$check$;
