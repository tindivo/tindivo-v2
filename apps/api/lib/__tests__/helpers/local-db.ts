/**
 * Helper de integración para tests contra la DB LOCAL de Supabase.
 *
 * GUARD ANTI-PRODUCCIÓN: aborta si la URL no apunta a 127.0.0.1.
 * Expone: cliente service_role tipado, seed de fraud claim, cleanup.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@tindivo/supabase'
import { assertDbLock } from '../../../../../scripts/db-lock-guard.mjs'

// ── Keys locales de Supabase CLI (hardcodeadas, son públicas en la documentación) ──
// https://supabase.com/docs/guides/local-development/cli/getting-started#local-environment-variables
const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'

// ═══════════════════════════════════════════════════════════════════════════════
// GUARD ANTI-PRODUCCIÓN — NUNCA debe poder tocar la DB remota.
// ═══════════════════════════════════════════════════════════════════════════════
function assertLocalOnly(url: string): void {
  const parsed = new URL(url)
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(
      `🚨 ABORT: La URL "${url}" NO es local. ` +
        'Este helper SOLO debe correr contra 127.0.0.1. ' +
        'NUNCA lo apuntes a producción.',
    )
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// CANDADO — la base local es compartida entre sesiones.
// Todo lo que importa este módulo escribe en ella (fixtures, `cleanup`, seeds,
// `afterAll`): sin el candado, borra los datos de otra sesión en plena corrida.
// Falla al IMPORTAR, antes de crear el cliente. Ver scripts/db-lock-guard.mjs.
// ═══════════════════════════════════════════════════════════════════════════════
assertDbLock()

// ── Cliente service_role tipado ────────────────────────────────────────────────
assertLocalOnly(LOCAL_URL)

export const localClient: SupabaseClient<Database> = createClient<Database>(
  LOCAL_URL,
  LOCAL_SERVICE_ROLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } },
)

/**
 * Escribe `app_settings.value` con un JSON CRUDO: PostgREST lo pasa a la base sin que JavaScript lo parsee, así que un
 * `8.0` llega a jsonb con su escala (`->>` da `'8.0'`), cosa que `update({ value })` no puede (lo serializa como `8`).
 * Solo para probar lo que lee `value->>clave`. La prueba restaura la fila después.
 */
export async function patchAppSettingRaw(key: string, rawValueJson: string): Promise<void> {
  const res = await fetch(`${LOCAL_URL}/rest/v1/app_settings?key=eq.${encodeURIComponent(key)}`, {
    method: 'PATCH',
    headers: {
      apikey: LOCAL_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${LOCAL_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: `{"value":${rawValueJson}}`,
  })
  if (!res.ok) throw new Error(`patchAppSettingRaw(${key}): ${res.status} ${await res.text()}`)
}

/** `timers` con `clave` sustituida por el JSON crudo `raw` (p. ej. `8.0`), listo para `patchAppSettingRaw`. */
export function timersWithRaw(timers: Record<string, unknown>, key: string, raw: string): string {
  const marker = '"__RAW__"'
  return JSON.stringify({ ...timers, [key]: '__RAW__' }).replace(marker, raw)
}

// ── Tipos de retorno del seed ─────────────────────────────────────────────────
// `SeededOrder` es el mínimo que `cleanup()` necesita para borrar lo sembrado.
export interface SeededOrder {
  userId: string
  businessId: string
  orderId: string
}

export interface SeedResult extends SeededOrder {
  claimId: string
  amount: number
}

// ── Seed: crea lo MÍNIMO para aprobar un fraud claim ──────────────────────────
// Tablas insertadas: auth.users → public.users (via trigger), businesses, orders,
// fraud_coverage_claims. Usa service_role que bypassa RLS.
export async function seedFraudClaim(amount = 20.0): Promise<SeedResult> {
  const userId = crypto.randomUUID()

  // 1. Crear auth user (dispara trigger handle_new_user → public.users)
  const { data: authUser, error: authErr } = await localClient.auth.admin.createUser({
    email: `test-${userId.slice(0, 8)}@integration.local`,
    password: 'test-password-12345',
    email_confirm: true,
    user_metadata: { full_name: 'Test Admin' },
  })
  if (authErr) throw new Error(`seed auth.users failed: ${authErr.message}`)
  const realUserId = authUser.user.id

  // 2. Crear business (FK a public.users.id, NOT NULL: user_id, name)
  const { data: biz, error: bizErr } = await localClient
    .from('businesses')
    .insert({
      user_id: realUserId,
      name: 'Test Restaurant Integration',
      balance_due: 0,
    })
    .select('id')
    .single()
  if (bizErr) throw new Error(`seed businesses failed: ${bizErr.message}`)

  // 3. Crear order (NOT NULL sin default, medido en information_schema:
  //    business_id, short_id, order_amount, delivery_fee, payment_intent)
  // OJO con payment_intent: los ÚNICOS valores válidos del enum son
  //    prepaid | pending_yape | pending_cash | pending_mixed
  // (medido en pg_enum). 'cash' NO existe y hacía fallar el seed.
  // short_id: 8 chars del charset [ABCDEFGHJKLMNPQRSTUVWXYZ23456789] (sin I/O/0/1)
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let shortId = ''
  for (let i = 0; i < 8; i++) shortId += charset[Math.floor(Math.random() * charset.length)]

  const { data: order, error: orderErr } = await localClient
    .from('orders')
    .insert({
      business_id: biz.id,
      short_id: shortId,
      customer_phone: '+51999000111',
      order_amount: 50.0,
      delivery_fee: 3.0,
      payment_intent: 'pending_cash',
    })
    .select('id')
    .single()
  if (orderErr) throw new Error(`seed orders failed: ${orderErr.message}`)

  // 4. Crear fraud_coverage_claim en status 'pending'
  // (NOT NULL: order_id, business_id, amount, reason, status)
  const { data: claim, error: claimErr } = await localClient
    .from('fraud_coverage_claims')
    .insert({
      order_id: order.id,
      business_id: biz.id,
      amount,
      reason: 'Test: cliente no pagó (integración)',
      status: 'pending',
      created_by: realUserId,
    })
    .select('id')
    .single()
  if (claimErr) throw new Error(`seed fraud_coverage_claims failed: ${claimErr.message}`)

  return {
    userId: realUserId,
    businessId: biz.id,
    orderId: order.id,
    claimId: claim.id,
    amount,
  }
}

// ── Seed de pedido PREPAGO para probar los timers de estado ───────────────────
// Crea usuario + negocio + un pedido `prepaid` en el estado pedido. Reusa el mismo
// cliente service_role y el guard anti-producción de arriba.
//
// Valores de enum confirmados contra pg_enum / constraints:
//   payment_intent     -> prepaid | pending_yape | pending_cash | pending_mixed
//   order_status       -> validando | pending_acceptance | ... | awaiting_payment
//   validation_context -> CHECK (validation_context IN ('antifraud','proof'))
export interface SeedOrderOptions {
  status?: 'pending_acceptance' | 'awaiting_payment' | 'validando'
  /**
   * Por defecto 'prepaid'. 'pending_cash' siembra una contraentrega (bloque 3 del barrido);
   * 'pending_yape' el pago único del cliente de confianza.
   */
  paymentIntent?: 'prepaid' | 'pending_cash' | 'pending_yape'
  paymentProofStatus?: 'pending'
  validationContext?: 'antifraud' | 'proof'
  proofAttempt?: number
  /**
   * Sin valor, la columna cae en su default de la base (`business_manual`). El pago único del cliente de confianza
   * (0302) solo atiende a `customer_pwa`: quien lo pruebe tiene que pedirlo.
   */
  source?: 'customer_pwa' | 'business_manual'
}

export async function seedPrepaidOrder(opts: SeedOrderOptions = {}): Promise<SeededOrder> {
  const {
    status = 'pending_acceptance',
    validationContext = 'antifraud',
    proofAttempt = 0,
    paymentIntent = 'prepaid',
    paymentProofStatus,
    source,
  } = opts

  const { data: authUser, error: authErr } = await localClient.auth.admin.createUser({
    email: `prepay-${crypto.randomUUID().slice(0, 8)}@integration.local`,
    password: 'test-password-12345',
    email_confirm: true,
    user_metadata: { full_name: 'Test Business Owner' },
  })
  if (authErr) throw new Error(`seed auth.users failed: ${authErr.message}`)
  const userId = authUser.user.id

  const { data: biz, error: bizErr } = await localClient
    .from('businesses')
    .insert({ user_id: userId, name: 'La Florencia (timer test)', balance_due: 0 })
    .select('id')
    .single()
  if (bizErr) throw new Error(`seed businesses failed: ${bizErr.message}`)

  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let shortId = ''
  for (let i = 0; i < 8; i++) shortId += charset[Math.floor(Math.random() * charset.length)]

  // El trigger `orders_before_write` sella el timestamp del estado en el INSERT.
  const { data: order, error: orderErr } = await localClient
    .from('orders')
    .insert({
      business_id: biz.id,
      short_id: shortId,
      customer_phone: '+51999000222',
      order_amount: 50.0,
      delivery_fee: 3.0,
      payment_intent: paymentIntent,
      status,
      validation_context: validationContext,
      proof_attempt: proofAttempt,
      ...(paymentProofStatus ? { payment_proof_status: paymentProofStatus } : {}),
      ...(source ? { source } : {}),
    })
    .select('id')
    .single()
  if (orderErr) throw new Error(`seed orders failed: ${orderErr.message}`)

  return { userId, businessId: biz.id, orderId: order.id }
}

/**
 * Teléfonos que los fixtures ponen en sus pedidos — el marcador que distingue
 * "esto lo sembró un test" de todo lo demás.
 *
 * Hace falta porque los pedidos que cuelgan del negocio e2e COMPARTIDO no se
 * pueden identificar por su negocio: ese negocio es mundo del seed y no se
 * borra. Los del tablero de demo (`seed-demo-board.ts`) llevan el teléfono a
 * NULL, así que filtrar por estos valores nunca los alcanza.
 */
export const TELEFONOS_FIXTURE = ['+51999000222', '+51999000333']

export const E2E = {
  BUSINESS_ID: 'e2e00000-0000-4000-8000-000000000010',
  // Segundo negocio del seed. Nació para ser el negocio SIN motorizados, pero
  // desde la 0133 los pares activos se vinculan solos, así que llega vinculado
  // como cualquier otro. Quien necesite el estado "no autorizado" lo construye
  // en su propio test borrando el vínculo y lo devuelve al terminar — así lo
  // hace G1 en `release-and-transfer.integration.test.ts`.
  BUSINESS_2_ID: 'e2e00000-0000-4000-8000-0000000000b1',
  BUSINESS_USER_ID: 'e2e00000-0000-4000-8000-000000000001',
  DRIVER_USER_ID: 'e2e00000-0000-4000-8000-000000000002',
  DRIVER_ID: 'e2e00000-0000-4000-8000-000000000050',
  DRIVER_2_USER_ID: 'e2e00000-0000-4000-8000-0000000000a2',
  DRIVER_2_ID: 'e2e00000-0000-4000-8000-0000000000d2',
}

export async function seedContraentregaOrder(targetBusinessId?: string): Promise<SeededOrder> {
  let userId = E2E.BUSINESS_USER_ID
  let bizId = targetBusinessId ?? ''

  if (!targetBusinessId) {
    const { data: authUser, error: authErr } = await localClient.auth.admin.createUser({
      email: `cash-${crypto.randomUUID().slice(0, 8)}@integration.local`,
      password: 'test-password-12345',
      email_confirm: true,
      user_metadata: { full_name: 'Test Business Owner' },
    })
    if (authErr) throw new Error(`seed auth.users failed: ${authErr.message}`)
    userId = authUser.user.id

    const { data: biz, error: bizErr } = await localClient
      .from('businesses')
      .insert({ user_id: userId, name: 'La Florencia (cash test)', balance_due: 0 })
      .select('id')
      .single()
    if (bizErr) throw new Error(`seed businesses failed: ${bizErr.message}`)
    bizId = biz.id
  }

  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let shortId = ''
  for (let i = 0; i < 8; i++) shortId += charset[Math.floor(Math.random() * charset.length)]

  const { data: order, error: orderErr } = await localClient
    .from('orders')
    .insert({
      business_id: bizId,
      short_id: shortId,
      customer_phone: '+51999000222',
      order_amount: 50.0,
      delivery_fee: 2.0,
      payment_intent: 'pending_cash',
      status: 'waiting_driver',
      appears_in_queue_at: new Date().toISOString(),
    })
    .select('id')
    .single()
  if (orderErr) throw new Error(`seed orders failed: ${orderErr.message}`)

  return { userId, businessId: bizId, orderId: order.id }
}

// ── Lectura de los timestamps de estado de un pedido ──────────────────────────
export interface OrderTimestamps {
  status: string
  pending_acceptance_at: string | null
  validating_at: string | null
  awaiting_payment_at: string | null
}

export async function readOrderTimestamps(orderId: string): Promise<OrderTimestamps> {
  const { data, error } = await localClient
    .from('orders')
    .select('status, pending_acceptance_at, validating_at, awaiting_payment_at')
    .eq('id', orderId)
    .single()
  if (error) throw new Error(`readOrderTimestamps failed: ${error.message}`)
  return data as unknown as OrderTimestamps
}

// ── Retroceder un timestamp SIN cambiar el status ─────────────────────────────
// Clave para que el test sea determinista y sin sleeps: el trigger solo toca los
// timestamps cuando `tg_op='INSERT' OR new.status IS DISTINCT FROM old.status`, así
// que un UPDATE que no altera el status no interfiere con el valor que escribimos.
// El valor se calcula a partir de un timestamp que YA generó la DB, no del reloj del
// host, para que no haya deriva entre el contenedor y la máquina que corre el test.
export async function backdateTimestamp(
  orderId: string,
  column: 'pending_acceptance_at' | 'awaiting_payment_at' | 'validating_at',
  fromDbTimestamp: string,
  minutesBack: number,
): Promise<string> {
  const backdated = new Date(
    new Date(fromDbTimestamp).getTime() - minutesBack * 60_000,
  ).toISOString()
  const { error } = await localClient
    .from('orders')
    .update({ [column]: backdated })
    .eq('id', orderId)
  if (error) throw new Error(`backdateTimestamp failed: ${error.message}`)
  return backdated
}

// ── Cambiar el status de un pedido (dispara el trigger) ───────────────────────
export async function setOrderStatus(orderId: string, status: string): Promise<void> {
  const { error } = await localClient.from('orders').update({ status }).eq('id', orderId)
  if (error) throw new Error(`setOrderStatus(${status}) failed: ${error.message}`)
}

// ── Deuda agregada desde el LEDGER (fuente de verdad, AGENTS.md §2.2) ─────────
// Replica EXACTAMENTE el criterio de settle_business_charges:
//   FROM business_charges WHERE business_id = X AND status = 'pending' -> sum(amount)
// Nota: NO filtra por charge_type — todos los tipos (commission, delivery_fee,
// refund_charge) suman deuda cobrable, igual que en la RPC de liquidación.
// La suma se hace en JS porque PostgREST no expone agregados por defecto.
export async function sumPendingLedgerDebt(businessId: string): Promise<number> {
  const { data, error } = await localClient
    .from('business_charges')
    .select('amount')
    .eq('business_id', businessId)
    .eq('status', 'pending')

  if (error) throw new Error(`sumPendingLedgerDebt failed: ${error.message}`)

  const total = (data ?? []).reduce((acc, row) => acc + Number(row.amount), 0)
  // Redondeo a 2 decimales: los montos son numeric(10,2) y sumarlos como float
  // puede arrastrar error binario (0.1 + 0.2).
  return Math.round(total * 100) / 100
}

// ── Cleanup: borra todo lo sembrado por el test ───────────────────────────────
// Orden: claims → orders → businesses → auth.users (cascade limpia el resto).
export async function cleanup(seed: SeededOrder): Promise<void> {
  await localClient.from('business_charges').delete().eq('order_id', seed.orderId)
  await localClient.from('fraud_coverage_claims').delete().eq('order_id', seed.orderId)
  // `domain_events` referencia el pedido por `aggregate_id`, SIN foreign key, así que no
  // cae por cascada al borrar la orden: hay que borrarlo explícitamente o cada corrida
  // deja eventos huérfanos acumulándose (medido: 4 tras dos corridas de la suite).
  await localClient.from('domain_events').delete().eq('aggregate_id', seed.orderId)
  await localClient.from('orders').delete().eq('id', seed.orderId)
  // Los negocios del SEED nunca se borran: son mundo compartido, no basura del
  // test. Borrar BUSINESS_2 aquí dejaba la suite dependiendo del orden de los
  // archivos y obligaba a re-sembrar entre corridas.
  if (seed.businessId !== E2E.BUSINESS_ID && seed.businessId !== E2E.BUSINESS_2_ID) {
    await localClient.from('businesses').delete().eq('id', seed.businessId)
  }
  if (seed.userId !== E2E.BUSINESS_USER_ID) {
    await localClient.from('users').delete().eq('id', seed.userId)
    await localClient.auth.admin.deleteUser(seed.userId)
  }
}

// ── Comprobantes en Storage ───────────────────────────────────────────────────
// La RPC `register_prepay_proof` exige que el archivo EXISTA y que su ruta sea
// `<usuario>/<pedido>/attempt-<n>-…`: los tests suben uno de verdad (un PNG de
// 1x1) con service_role y lo borran al terminar.
const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
)

export async function uploadProofObject(
  userId: string,
  orderId: string,
  attempt: number,
  tag = crypto.randomUUID().slice(0, 8),
): Promise<string> {
  const path = `${userId}/${orderId}/attempt-${attempt}-${tag}.png`
  const { error } = await localClient.storage
    .from('payment-proofs')
    .upload(path, PNG_1X1, { contentType: 'image/png' })
  if (error) throw new Error(`no se pudo subir el comprobante de prueba: ${error.message}`)
  return path
}

export async function removeProofObjects(userId: string, orderId: string): Promise<void> {
  const folder = `${userId}/${orderId}`
  const { data } = await localClient.storage.from('payment-proofs').list(folder)
  const names = (data ?? []).map((f) => `${folder}/${f.name}`)
  if (names.length) await localClient.storage.from('payment-proofs').remove(names)
}
