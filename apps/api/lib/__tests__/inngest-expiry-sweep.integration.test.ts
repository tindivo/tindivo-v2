/**
 * Test de INTEGRACIÓN del despertador de Inngest (decisión de Fable, 2026-12-20). Corre contra la DB LOCAL.
 *
 * QUÉ PROTEGE
 * Inngest ya no cancela por su cuenta (`expire_order`, con su propio `?? 8` y el plazo fijado al recibir el evento):
 * duerme `wakeDelayMs` y al despertar llama a `runExpirySweep`, el mismo `cancel_expired_prepay_orders()` del pg_cron.
 * Aquí se ejercitan contra la base real los HELPERS que usan esos pasos (`readTimerSettings`, `wakeDelayMs`,
 * `runExpirySweep`), no los handlers de Inngest: los handlers (secuencia de pasos, salida temprana, el 0 sin
 * `step.sleep`) los ejecuta `lib/inngest/__tests__/order-timeouts-handlers.test.ts` con un `step` falso. En cada caso
 * se afirma A LA VEZ el estado del pedido y lo que anuncia la API (`currentWaitOf` sobre `readTimerSettings`): lo que
 * se cancela y lo que se promete tienen que coincidir.
 *
 *   (a) plazo vencido: cancela con el motivo y la nota del bloque, y un solo `OrderExpired`;
 *   (b) plazo extendido a 12 con un pedido de hace 9 minutos: despertar no lo toca; cae pasado el 12;
 *   (c) plazo acortado a 8: el barrido lo cancela; un despertar tardío no encuentra nada ni repite el evento;
 *   (d) `'x'` u `8.0` en una clave: el despertador no duerme, el barrido lanza, nadie cancela y la API dice null;
 *   (e) un pedido `confirmed` queda intacto;
 *   (f) bloques 3 y 4: validación humana y revisión del comprobante.
 *
 * AISLAMIENTO: el barrido actúa sobre TODA la tabla. Los asserts miran solo los pedidos de este fichero, y
 * `fileParallelism: false` garantiza que no hay fixtures de otros ficheros vivos. `timers` se restaura al final.
 */
import {
  currentWaitOf,
  readTimerSettings,
  runExpirySweep,
  type WaitOrder,
  wakeDelayMs,
} from '@tindivo/backend/ordering'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  backdateTimestamp,
  cleanup,
  localClient,
  patchAppSettingRaw,
  type SeededOrder,
  seedPrepaidOrder,
  setOrderStatus,
  timersWithRaw,
} from './helpers/local-db'

const MIN = 60_000

interface Pedido {
  status: string
  cancel_reason: string | null
  cancel_note: string | null
  payment_intent: string
  validation_context: string | null
  created_at: string | null
  pending_acceptance_at: string | null
  awaiting_payment_at: string | null
  validating_at: string | null
  updated_at: string | null
}

async function leer(orderId: string): Promise<Pedido> {
  const { data, error } = await localClient
    .from('orders')
    .select(
      'status,cancel_reason,cancel_note,payment_intent,validation_context,created_at,pending_acceptance_at,awaiting_payment_at,validating_at,updated_at',
    )
    .eq('id', orderId)
    .single()
  if (error) throw new Error(`leer(${orderId}) failed: ${error.message}`)
  return data as unknown as Pedido
}

const waitOrder = (p: Pedido): WaitOrder => ({
  status: p.status,
  paymentIntent: p.payment_intent,
  validationContext: p.validation_context,
  createdAt: p.created_at,
  pendingAcceptanceAt: p.pending_acceptance_at,
  awaitingPaymentAt: p.awaiting_payment_at,
  validatingAt: p.validating_at,
  updatedAt: p.updated_at,
})

/** Lo que anuncia la API para ese pedido ahora mismo, con la lectura real de `timers`. */
async function anuncio(orderId: string) {
  const settings = await readTimerSettings(localClient)
  if (settings === undefined) throw new Error('readTimerSettings falló')
  return currentWaitOf(waitOrder(await leer(orderId)), settings?.waitTexts ?? null, new Date())
}

async function eventosExpirados(orderId: string): Promise<number> {
  const { count, error } = await localClient
    .from('domain_events')
    .select('id', { count: 'exact', head: true })
    .eq('aggregate_id', orderId)
    .eq('event_type', 'OrderExpired')
  if (error) throw new Error(`eventosExpirados failed: ${error.message}`)
  return count ?? 0
}

/** El `now()` de la BASE, no el del host. */
async function marcaDeLaBase(
  orderId: string,
  columna: 'pending_acceptance_at' | 'validating_at',
): Promise<string> {
  const p = await leer(orderId)
  const valor = p[columna]
  if (!valor) throw new Error(`la columna ${columna} vino NULL`)
  return valor
}

let original: Record<string, unknown>

async function escribirTimers(cambios: Record<string, unknown>): Promise<void> {
  const { error } = await localClient
    .from('app_settings')
    .update({ value: { ...original, ...cambios } as never })
    .eq('key', 'timers')
  if (error) throw new Error(`escribirTimers failed: ${error.message}`)
}

beforeAll(async () => {
  const { data, error } = await localClient
    .from('app_settings')
    .select('value')
    .eq('key', 'timers')
    .single()
  if (error) throw new Error(`leer timers failed: ${error.message}`)
  original = data.value as Record<string, unknown>
})

afterAll(async () => {
  await localClient
    .from('app_settings')
    .update({ value: original as never })
    .eq('key', 'timers')
})

async function pendienteDeHace(minutos: number): Promise<SeededOrder> {
  const seed = await seedPrepaidOrder({ status: 'pending_acceptance' })
  const marca = await marcaDeLaBase(seed.orderId, 'pending_acceptance_at')
  await backdateTimestamp(seed.orderId, 'pending_acceptance_at', marca, minutos)
  return seed
}

describe('despertador de Inngest → cancel_expired_prepay_orders (integración)', () => {
  describe('(a) plazo vencido', () => {
    let seed: SeededOrder
    beforeAll(async () => {
      await escribirTimers({ acceptanceMinutes: 8 })
      seed = await pendienteDeHace(10)
    })
    afterAll(async () => cleanup(seed))

    it('la API ya lo da por vencido y el despertador dormía 8 minutos', async () => {
      expect(wakeDelayMs(await readTimerSettings(localClient), 'acceptance')).toBe(8 * MIN)
      expect(await anuncio(seed.orderId)).toMatchObject({
        kind: 'acceptance',
        totalMinutes: 8,
        remainingSeconds: 0,
      })
    })

    it('el barrido cancela con el motivo y la nota del bloque 1, y emite un solo OrderExpired', async () => {
      await runExpirySweep(localClient)
      await runExpirySweep(localClient)
      const p = await leer(seed.orderId)
      expect(p.status).toBe('cancelled')
      expect(p.cancel_reason).toBe('pending_acceptance_timeout')
      expect(p.cancel_note).toContain('en 8 minutos')
      expect(await eventosExpirados(seed.orderId)).toBe(1)
      expect(await anuncio(seed.orderId)).toBeNull()
    })
  })

  describe('(b) plazo extendido de 8 a 12, pedido de hace 9 minutos', () => {
    let seed: SeededOrder
    beforeAll(async () => {
      await escribirTimers({ acceptanceMinutes: 12 })
      seed = await pendienteDeHace(9)
    })
    afterAll(async () => cleanup(seed))

    it('Inngest despierta (a los 8 que calculó antes) y el barrido no lo toca; la API anuncia unos 3 minutos', async () => {
      await runExpirySweep(localClient)
      expect((await leer(seed.orderId)).status).toBe('pending_acceptance')
      const w = await anuncio(seed.orderId)
      expect(w).toMatchObject({ kind: 'acceptance', totalMinutes: 12 })
      expect(w?.remainingSeconds).toBeGreaterThan(120)
      expect(w?.remainingSeconds).toBeLessThanOrEqual(200)
      expect(await eventosExpirados(seed.orderId)).toBe(0)
    })

    it('pasado el minuto 12 el barrido lo cancela, con la nota de 12', async () => {
      const marca = await marcaDeLaBase(seed.orderId, 'pending_acceptance_at')
      await backdateTimestamp(seed.orderId, 'pending_acceptance_at', marca, 4)
      expect((await anuncio(seed.orderId))?.remainingSeconds).toBe(0)
      await runExpirySweep(localClient)
      const p = await leer(seed.orderId)
      expect(p.status).toBe('cancelled')
      expect(p.cancel_note).toContain('en 12 minutos')
      expect(await eventosExpirados(seed.orderId)).toBe(1)
    })
  })

  describe('(c) plazo acortado de 12 a 8, pedido de hace 9 minutos', () => {
    let seed: SeededOrder
    beforeAll(async () => {
      await escribirTimers({ acceptanceMinutes: 8 })
      seed = await pendienteDeHace(9)
    })
    afterAll(async () => cleanup(seed))

    it('la API lo da por vencido y el barrido (el cron) lo cancela', async () => {
      expect(await anuncio(seed.orderId)).toMatchObject({ totalMinutes: 8, remainingSeconds: 0 })
      await runExpirySweep(localClient)
      expect((await leer(seed.orderId)).status).toBe('cancelled')
    })

    it('el despertar de Inngest a los 12 no encuentra nada ni repite el evento', async () => {
      await runExpirySweep(localClient)
      expect((await leer(seed.orderId)).status).toBe('cancelled')
      expect(await eventosExpirados(seed.orderId)).toBe(1)
    })
  })

  describe("(d) una clave que `::int` no lee: 'x' o 8.0", () => {
    let seed: SeededOrder
    beforeAll(async () => {
      await escribirTimers({ acceptanceMinutes: 8 })
      seed = await pendienteDeHace(10)
    })
    afterAll(async () => {
      await escribirTimers({})
      await cleanup(seed)
    })

    for (const [clave, crudo] of [
      ['validationMinutes', '"x"'],
      ['paymentMinutes', '8.0'],
    ] as const) {
      it(`${clave} = ${crudo}: el despertador no duerme, el barrido lanza, nadie cancela y la API dice null`, async () => {
        await patchAppSettingRaw('timers', timersWithRaw(original, clave, crudo))
        const settings = await readTimerSettings(localClient)
        expect(wakeDelayMs(settings, 'acceptance')).toBeNull()
        await expect(runExpirySweep(localClient)).rejects.toThrow()
        expect((await leer(seed.orderId)).status).toBe('pending_acceptance')
        expect(await anuncio(seed.orderId)).toBeNull()
        expect(await eventosExpirados(seed.orderId)).toBe(0)
      })
    }
  })

  describe('(e) un pedido que ya no está pendiente', () => {
    let seed: SeededOrder
    beforeAll(async () => {
      await escribirTimers({ acceptanceMinutes: 8 })
      seed = await pendienteDeHace(30)
      await setOrderStatus(seed.orderId, 'confirmed')
    })
    afterAll(async () => cleanup(seed))

    it('queda intacto y la API no anuncia plazo', async () => {
      await runExpirySweep(localClient)
      const p = await leer(seed.orderId)
      expect(p.status).toBe('confirmed')
      expect(p.cancel_reason).toBeNull()
      expect(await anuncio(seed.orderId)).toBeNull()
      expect(await eventosExpirados(seed.orderId)).toBe(0)
    })
  })

  describe('(f) bloques 3 y 4: validación humana y revisión del comprobante', () => {
    let contraentrega: SeededOrder
    let prepago: SeededOrder
    beforeAll(async () => {
      await escribirTimers({})
      const settings = await readTimerSettings(localClient)
      if (!settings) throw new Error('sin fila de timers')
      contraentrega = await seedPrepaidOrder({ status: 'pending_acceptance' })
      await localClient
        .from('orders')
        .update({ payment_intent: 'pending_cash', validation_context: 'antifraud' })
        .eq('id', contraentrega.orderId)
      await setOrderStatus(contraentrega.orderId, 'validando')

      prepago = await seedPrepaidOrder({ status: 'pending_acceptance' })
      await localClient
        .from('orders')
        .update({ validation_context: 'proof', comprobante_prepago_url: 'proofs/x.jpg' })
        .eq('id', prepago.orderId)
      await setOrderStatus(prepago.orderId, 'validando')

      // Un minuto más que el plazo de cada uno, leídos como los lee el cron.
      for (const [s, kind] of [
        [contraentrega, 'validation'],
        [prepago, 'proof_review'],
      ] as const) {
        const minutos = (wakeDelayMs(settings, kind) ?? 0) / MIN
        const marca = await marcaDeLaBase(s.orderId, 'validating_at')
        await backdateTimestamp(s.orderId, 'validating_at', marca, minutos + 1)
      }
    })
    afterAll(async () => {
      await cleanup(contraentrega)
      await cleanup(prepago)
    })

    it('la API anuncia los dos plazos vencidos, cada uno con su reloj', async () => {
      expect(await anuncio(contraentrega.orderId)).toMatchObject({
        kind: 'validation',
        remainingSeconds: 0,
      })
      expect(await anuncio(prepago.orderId)).toMatchObject({
        kind: 'proof_review',
        remainingSeconds: 0,
      })
    })

    it('el barrido cancela la contraentrega con validation_timeout y el prepago con prepay_timeout', async () => {
      await runExpirySweep(localClient)
      const c = await leer(contraentrega.orderId)
      const p = await leer(prepago.orderId)
      expect(c.status).toBe('cancelled')
      expect(c.cancel_reason).toBe('validation_timeout')
      expect(p.status).toBe('cancelled')
      expect(p.cancel_reason).toBe('prepay_timeout')
      expect(await eventosExpirados(contraentrega.orderId)).toBe(1)
      expect(await eventosExpirados(prepago.orderId)).toBe(1)
      expect(await anuncio(contraentrega.orderId)).toBeNull()
      expect(await anuncio(prepago.orderId)).toBeNull()
    })
  })
})
