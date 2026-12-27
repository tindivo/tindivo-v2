/**
 * D-1 (Fable, 2026-12-27) · «Un pedido activo por cliente y restaurante» también con dos envíos a la vez.
 *
 * `create_customer_order` leía si había un pedido activo sin ningún candado: dos envíos simultáneos con claves
 * distintas (dos pestañas, o la web y la app) no se veían y creaban dos pedidos. La 0304 toma un candado por
 * cliente antes de esa lectura. La clave de idempotencia no cubre este caso: cada envío trae la suya.
 *
 *   R1 · doce rondas de dos envíos a la vez: siempre uno, y el otro recibe el rechazo de siempre.
 *   R2 · con el primero sin confirmar, el segundo espera y lo ve (el intercalado que fallaba, sin depender de la suerte).
 *   R3 · si el primero se deshace, el segundo crea.
 *   R4 · cinco envíos a la vez; y la misma clave repetida junto a otra distinta.
 *   R5 · otro cliente no espera; el mismo cliente en otro restaurante sí puede pedir.
 *   R6 · junto a pagar, cancelar, no vino, Entregas, cambio de celular y borrar la cuenta: ningún interbloqueo.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { E2E } from '../../scripts/e2e-fixtures'
import { createIdempotently } from '../http/idempotency'
import { localClient as db, removeProofObjects, uploadProofObject } from './helpers/local-db'
import { callCreateCourierOrder, patchCourierSettings } from './helpers/local-db-courier'
import { cleanupPhoneSecurityFixtures } from './helpers/phone-security-fixtures'
import { psql, sesionRetenida } from './helpers/psql-session'

const NOMBRE = 'Vecino Doble Envío'
const RECHAZO =
  'Ya tienes un pedido activo en este restaurante. Espera a que termine antes de hacer uno nuevo.'
/** `sesionRetenida` duerme 2 s: quien no espera termina bastante antes. */
const SIN_ESPERAR_MS = 1500

interface Cliente {
  id: string
  tel9: string
}

const clientes: string[] = []
let courierAntes: unknown = null
let itemOtroRestaurante = ''
let categoriaOtroRestaurante = ''

const telefono = () => `9${Math.floor(10_000_000 + Math.random() * 89_999_999)}`

async function crearCliente(): Promise<Cliente> {
  const tel9 = telefono()
  const { data, error } = await db.auth.admin.createUser({
    email: `doble-${tel9}@integration.local`,
    password: 'test-password-12345',
    email_confirm: true,
    user_metadata: { full_name: NOMBRE },
  })
  if (error) throw new Error(error.message)
  clientes.push(data.user.id)
  await db
    .from('customer_profiles')
    .insert({
      user_id: data.user.id,
      full_name: NOMBRE,
      phone: `+51${tel9}`,
      phone_verified_at: new Date().toISOString(),
    })
    .throwOnError()
  return { id: data.user.id, tel9 }
}

function argumentos(c: Cliente, enOtro = false) {
  return {
    p_customer_user_id: c.id,
    p_business_id: enOtro ? E2E.BUSINESS_2_ID : E2E.BUSINESS_ID,
    p_delivery_method: 'pickup',
    p_payment_intent: 'prepaid',
    p_customer_name: NOMBRE,
    p_customer_phone: c.tel9,
    p_delivery_address: '',
    p_delivery_reference: '',
    p_items: [
      {
        menu_item_id: enOtro ? itemOtroRestaurante : E2E.ITEM_POLLO_ID,
        quantity: 1,
        modifiers: [],
      },
    ],
    p_source: 'customer_pwa',
    p_pickup_timing: 'now',
  }
}

/** Un envío como los de la API: con su propia clave si no se pasa una. */
const enviar = (c: Cliente, key: string = crypto.randomUUID(), enOtro = false) =>
  createIdempotently(db, {
    userId: c.id,
    scope: 'create_order',
    key,
    requestHash: 'h',
    args: argumentos(c, enOtro),
  })

type Envio = Awaited<ReturnType<typeof enviar>>
const idDe = (e: Envio) => (e.data?.data as { id: string } | undefined)?.id

const crearEnSql = (c: Cliente) =>
  `select public.create_order_idempotently('${c.id}', 'create_order', '${crypto.randomUUID()}', 'h',
     '${JSON.stringify(argumentos(c))}'::jsonb);`

async function pedidosDe(c: Cliente, businessId: string = E2E.BUSINESS_ID) {
  const { data } = await db
    .from('orders')
    .select('id,short_id,status')
    .eq('customer_user_id', c.id)
    .eq('business_id', businessId)
    .throwOnError()
  return data ?? []
}

/** El que no creó recibió exactamente el rechazo que ya existía, con el pedido que sí se creó en `details`. */
async function esperarUnoSolo(c: Cliente, envios: Envio[]) {
  const pedidos = await pedidosDe(c)
  expect(pedidos).toHaveLength(1)
  const [p] = pedidos
  for (const e of envios) {
    if (!e.error) {
      expect(idDe(e)).toBe(p?.id)
      continue
    }
    expect(e.error).toMatchObject({
      code: 'P0001',
      message: RECHAZO,
      details: `active_order_block:${p?.id}:${p?.short_id}:pending_acceptance`,
    })
  }
}

beforeAll(async () => {
  const { data } = await db.from('app_settings').select('value').eq('key', 'courier').single()
  courierAntes = data?.value ?? null
  await patchCourierSettings({ enabled: true, ignoreSchedule: true })
  const { data: categoria } = await db
    .from('menu_categories')
    .insert({ business_id: E2E.BUSINESS_2_ID, name: 'Doble envío' })
    .select('id')
    .single()
    .throwOnError()
  categoriaOtroRestaurante = categoria?.id ?? ''
  const { data: item } = await db
    .from('menu_items')
    .insert({
      business_id: E2E.BUSINESS_2_ID,
      category_id: categoriaOtroRestaurante,
      name: 'Plato doble envío',
      base_price: 20,
    })
    .select('id')
    .single()
    .throwOnError()
  itemOtroRestaurante = item?.id ?? ''
})

afterAll(async () => {
  for (const id of clientes.splice(0)) {
    const { data } = await db.from('orders').select('id').eq('customer_user_id', id)
    const ids = (data ?? []).map((o) => o.id)
    for (const orderId of ids) await removeProofObjects(id, orderId)
    // Cada falta por no venir abre su reporte (trigger de `customer_strikes`).
    await db.from('reports').delete().eq('customer_user_id', id)
    await db.from('customer_strikes').delete().eq('customer_user_id', id)
    if (ids.length > 0) {
      await db.from('customer_strikes').delete().in('order_id', ids)
      await db.from('business_charges').delete().in('order_id', ids)
      await db.from('domain_events').delete().in('aggregate_id', ids)
      await db.from('order_event_log').delete().in('order_id', ids)
      await db.from('customer_order_items').delete().in('order_id', ids)
      await db.from('orders').delete().in('id', ids)
    }
    await db.from('courier_orders').delete().eq('customer_user_id', id)
    await db.from('creation_idempotency').delete().eq('user_id', id)
    await db.from('idempotency_keys').delete().eq('user_id', id)
    await cleanupPhoneSecurityFixtures(db, [id])
    await db.from('customer_profiles').delete().eq('user_id', id)
    await db.from('users').delete().eq('id', id)
    await db.auth.admin.deleteUser(id)
  }
  await db.from('menu_items').delete().eq('id', itemOtroRestaurante)
  await db.from('menu_categories').delete().eq('id', categoriaOtroRestaurante)
  if (courierAntes)
    await db
      .from('app_settings')
      .update({ value: courierAntes as never })
      .eq('key', 'courier')
}, 60_000)

describe('D-1 · un pedido activo por cliente y restaurante, también a la vez', () => {
  it('R1. doce rondas de dos envíos simultáneos con claves distintas: siempre un solo pedido', async () => {
    const creados: number[] = []
    for (let ronda = 0; ronda < 12; ronda++) {
      const c = await crearCliente()
      const envios = await Promise.all([enviar(c), enviar(c)])
      creados.push((await pedidosDe(c)).length)
      if (creados.at(-1) === 1) await esperarUnoSolo(c, envios)
    }
    expect(creados).toEqual(Array(12).fill(1))
  }, 60_000)

  it('R2. con el primero creado y sin confirmar, el segundo espera y recibe el rechazo de siempre', async () => {
    const c = await crearCliente()
    const { terminado } = await sesionRetenida(`doble-${c.tel9}`, crearEnSql(c))
    const segundo = await enviar(c)
    await terminado
    await esperarUnoSolo(c, [segundo])
    expect(segundo.error).not.toBeNull()
  })

  it('R3. si el primero se deshace, el segundo crea su pedido', async () => {
    const c = await crearCliente()
    const { terminado } = await sesionRetenida(`deshace-${c.tel9}`, crearEnSql(c), 'ROLLBACK')
    const segundo = await enviar(c)
    await terminado
    expect(segundo.error).toBeNull()
    await esperarUnoSolo(c, [segundo])
  })

  it('R4a. cinco envíos a la vez con cinco claves: uno crea y cuatro reciben el rechazo', async () => {
    for (let ronda = 0; ronda < 3; ronda++) {
      const c = await crearCliente()
      const envios = await Promise.all(Array.from({ length: 5 }, () => enviar(c)))
      await esperarUnoSolo(c, envios)
      expect(envios.filter((e) => !e.error)).toHaveLength(1)
    }
  }, 30_000)

  it('R4b. la misma clave repetida junto a otra distinta: un pedido, y la clave que creó lo sigue devolviendo', async () => {
    for (let ronda = 0; ronda < 5; ronda++) {
      const c = await crearCliente()
      const clave = crypto.randomUUID()
      const [a, otra, b] = await Promise.all([enviar(c, clave), enviar(c), enviar(c, clave)])
      await esperarUnoSolo(c, [a, otra, b])
      expect(idDe(a)).toBe(idDe(b))
      expect(Boolean(a.error)).not.toBe(Boolean(otra.error))
      if (!a.error) {
        const despues = await enviar(c, clave)
        expect(despues.data?.replayed).toBe(true)
        expect(idDe(despues)).toBe(idDe(a))
      }
    }
  }, 30_000)

  it('R5a. otro cliente no espera al que está creando', async () => {
    const a = await crearCliente()
    const b = await crearCliente()
    const { terminado } = await sesionRetenida(`otro-${a.tel9}`, crearEnSql(a))
    const inicio = Date.now()
    const deB = await enviar(b)
    const ms = Date.now() - inicio
    await terminado
    expect(deB.error).toBeNull()
    expect(ms).toBeLessThan(SIN_ESPERAR_MS)
  })

  it('R5b. la regla sigue siendo por restaurante: el mismo cliente pide a la vez en dos', async () => {
    const c = await crearCliente()
    const envios = await Promise.all([enviar(c), enviar(c, crypto.randomUUID(), true)])
    expect(envios.map((e) => e.error)).toEqual([null, null])
    expect(await pedidosDe(c)).toHaveLength(1)
    expect(await pedidosDe(c, E2E.BUSINESS_2_ID)).toHaveLength(1)
  })

  it('R6. a la vez que pagar, cancelar, no vino, Entregas, celular nuevo y borrar la cuenta: sin interbloqueos', async () => {
    const interbloqueos = async () => {
      const r = await psql(
        'select deadlocks from pg_stat_database where datname = current_database();',
      )
      return Number(r.lineas[0])
    }
    const antes = await interbloqueos()
    /** Cuántas veces entró de verdad cada operación: sin esto, un rechazo temprano daría verde sin probar nada. */
    const entraron: Record<string, number> = {}
    for (let ronda = 0; ronda < 12; ronda++) {
      const c = await crearCliente()
      // Un pedido anterior en OTRO restaurante, para moverlo a la vez que se crea en este.
      const previo = await enviar(c, crypto.randomUUID(), true)
      expect(previo.error).toBeNull()
      const previoId = idDe(previo) ?? ''
      const movimiento = (['no vino', 'cancelar', 'pagar'] as const)[ronda % 3]
      if (movimiento === 'no vino') {
        // Con una falta previa, `pickup_no_show` además escribe el perfil que la creación lee FOR SHARE.
        await db
          .from('customer_strikes')
          .insert({ customer_user_id: c.id, phone: c.tel9, reason: 'no_show' })
          .throwOnError()
      }
      await db
        .from('orders')
        .update(
          movimiento === 'no vino'
            ? {
                status: 'ready_for_pickup',
                // Ya pasó la espera de `noShowWaitMinutes`.
                ready_for_pickup_at: new Date(Date.now() - 3_600_000).toISOString(),
              }
            : { status: 'awaiting_payment' },
        )
        .eq('id', previoId)
        .throwOnError()

      const captura = movimiento === 'pagar' ? await uploadProofObject(c.id, previoId, 1) : ''
      const mover = () =>
        movimiento === 'pagar'
          ? db.rpc('register_prepay_proof', {
              p_order_id: previoId,
              p_customer_user_id: c.id,
              p_path: captura,
            })
          : db.rpc('advance_order', {
              p_order_id: previoId,
              p_actor_user_id: E2E.BUSINESS_2_USER_ID,
              p_actor_role: 'business',
              p_action: movimiento === 'no vino' ? 'pickup_no_show' : 'cancel',
              p_params: { reason: 'business_cancelled', cancelReasonDetail: 'out_of_stock' },
            })
      const clave = crypto.randomUUID()
      const resultados = await Promise.all([
        enviar(c, clave).then((r) => ['crear', r.error] as const),
        enviar(c).then((r) => ['crear', r.error] as const),
        enviar(c, clave).then((r) => ['crear', r.error] as const),
        mover().then((r) => [movimiento, r.error] as const),
        callCreateCourierOrder({ customerUserId: c.id, requesterPhone: c.tel9 }).then(
          (r) => ['entrega', r.error] as const,
        ),
        db
          .rpc('claim_customer_phone', { p_user_id: c.id, p_phone: `+51${telefono()}` })
          .then((r) => ['celular', r.error] as const),
        db
          .rpc('delete_customer_account', { p_user_id: c.id })
          .then((r) => ['borrar', r.error] as const),
      ])
      for (const [que, error] of resultados) {
        expect(error?.code, `${que}: ${error?.message}`).not.toBe('40P01')
        if (!error) entraron[que] = (entraron[que] ?? 0) + 1
      }
      expect((await pedidosDe(c)).length).toBeLessThanOrEqual(1)
    }
    for (const que of ['crear', 'no vino', 'cancelar', 'pagar', 'entrega', 'celular', 'borrar'])
      expect(entraron[que] ?? 0, `${que} no entró ni una vez`).toBeGreaterThan(0)
    // El contador de la base ve también el interbloqueo que alguna función se hubiera tragado.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    expect(await interbloqueos()).toBe(antes)
  }, 90_000)
})
