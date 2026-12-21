import { getDeps } from '@tindivo/backend/composition'
import { readTimerSettings, runExpirySweep, wakeDelayMs } from '@tindivo/backend/ordering'
import { applyRetentionPolicy, purgeDeletedAccountProofs } from '@tindivo/backend/retention'
import type { InngestFunction } from 'inngest'
import { ensureBackendConfigured } from '../../src/next-adapter'
import { processPendingOutboxEvents } from '../outbox/processor'
import { createServiceClient } from '../supabase/service'
import {
  type CourierOrderCreatedData,
  EVENT_COURIER_ORDER_CREATED,
  EVENT_ORDER_APPEAL_CREATED,
  EVENT_ORDER_CREATED,
  EVENT_ORDER_PAYMENT_TIMEOUT,
  EVENT_ORDER_PREPAY,
  EVENT_ORDER_PREPAY_PROOF_UPLOADED,
  EVENT_ORDER_PROOF_REJECTED_FINAL,
  EVENT_ORDER_VALIDATION,
  EVENT_TRANSFER_REQUESTED,
  inngest,
  type OrderCreatedData,
  type OrderPaymentTimeoutData,
  type OrderPrepayData,
  type OrderValidationData,
  type TransferRequestedData,
} from './client'

/**
 * Despertadores de los plazos del pedido (decisión de Fable, 2026-12-20). Inngest ya no cancela por su cuenta: duerme
 * el plazo que aplica el cron, leído como `currentWait` (`wakeDelayMs`), y al despertar llama al MISMO barrido del
 * pg_cron (`runExpirySweep` → `cancel_expired_prepay_orders`). Un solo escritor de cancelaciones por tiempo: lo que se
 * cancela y lo que anuncia la API coinciden por construcción. El barrido re-chequea estado y plazo, así que despertar
 * antes de tiempo (el admin alargó el plazo) no toca el pedido: lo cancela el cron cuando toca.
 * Si el cron abortaría (una clave de `timers` que `::int` no lee), el despertador termina sin dormir; si la lectura
 * falla, el paso lanza y Inngest reintenta. `sleepMs` solo lo usan los tests.
 */
const TIMERS_UNREADABLE = { expired: false, reason: 'timers_unreadable' } as const

/** Timeout de aceptación: `timers.acceptanceMinutes` (respaldo del cron: 5). */
export const orderAcceptanceTimeout: InngestFunction.Any = inngest.createFunction(
  {
    id: 'order-acceptance-timeout',
    name: 'Auto-cancelar pedido no aceptado',
    triggers: [{ event: EVENT_ORDER_CREATED }],
    cancelOn: [
      { event: EVENT_ORDER_PAYMENT_TIMEOUT, match: 'data.orderId' },
      { event: EVENT_ORDER_VALIDATION, match: 'data.orderId' },
    ],
  },
  async ({ event, step }) => {
    const { sleepMs: override } = event.data as OrderCreatedData

    const sleepMs = await step.run('resolve-deadline', async () => {
      if (typeof override === 'number') return override
      return wakeDelayMs(await readTimerSettings(createServiceClient()), 'acceptance')
    })
    if (sleepMs === null) return TIMERS_UNREADABLE

    await step.sleep('acceptance-window', sleepMs)

    return await step.run('expire-if-still-pending', async () =>
      runExpirySweep(createServiceClient()),
    )
  },
)

export const orderValidationTimeout: InngestFunction.Any = inngest.createFunction(
  {
    id: 'order-validation-timeout',
    name: 'Auto-cancelar pedido sin validar',
    triggers: [{ event: EVENT_ORDER_VALIDATION }],
    cancelOn: [
      { event: EVENT_ORDER_VALIDATION, match: 'data.orderId' },
      { event: EVENT_ORDER_PAYMENT_TIMEOUT, match: 'data.orderId' },
    ],
  },
  async ({ event, step }) => {
    const { orderId, sleepMs: override } = event.data as OrderValidationData
    const { sleepMs, isProof } = await step.run('resolve-deadline', async () => {
      if (typeof override === 'number') return { sleepMs: override, isProof: false }
      const svc = createServiceClient()
      const [orderRes, settings] = await Promise.all([
        svc
          .from('orders')
          .select('payment_intent,validation_context')
          .eq('id', orderId)
          .maybeSingle(),
        readTimerSettings(svc),
      ])
      // Bloques 3 y 4 de la 0287: comprobante (contexto `proof` o cualquier prepago) o validación humana.
      const isProof =
        orderRes.data?.validation_context === 'proof' || orderRes.data?.payment_intent === 'prepaid'
      return { sleepMs: wakeDelayMs(settings, isProof ? 'proof_review' : 'validation'), isProof }
    })
    if (sleepMs === null) return TIMERS_UNREADABLE
    await step.sleep('validation-window', sleepMs)
    return await step.run('expire-if-still-validando', async () => {
      const svc = createServiceClient()
      if (isProof) {
        // La revisión del comprobante sigue como estaba: `expire_order` con `prepay_timeout`, que en `validando`
        // no hace nada. Pasa al barrido en su propio commit.
        const { data, error } = await svc.rpc('expire_order', {
          p_order_id: orderId,
          p_reason: 'prepay_timeout',
        })
        if (error) throw new Error(error.message)
        return data
      }
      return runExpirySweep(svc)
    })
  },
)

/**
 * Timeout de pago: `timers.paymentMinutes` (respaldo del cron: 15) en `awaiting_payment`; el barrido cancela con
 * `prepay_timeout`. `cancelOn` cancela ejecuciones anteriores si se reemite el evento o se sube comprobante.
 * Sigue sin registrarse en el `serve` (deuda aparte).
 */
export const orderPaymentTimeout: InngestFunction.Any = inngest.createFunction(
  {
    id: 'order-payment-timeout',
    name: 'Auto-cancelar pago no realizado',
    triggers: [{ event: EVENT_ORDER_PAYMENT_TIMEOUT }],
    cancelOn: [
      { event: EVENT_ORDER_PAYMENT_TIMEOUT, match: 'data.orderId' },
      { event: EVENT_ORDER_PREPAY_PROOF_UPLOADED, match: 'data.orderId' },
    ],
  },
  async ({ event, step }) => {
    const { sleepMs: override } = event.data as OrderPaymentTimeoutData
    const sleepMs = await step.run('resolve-deadline', async () => {
      if (typeof override === 'number') return override
      return wakeDelayMs(await readTimerSettings(createServiceClient()), 'payment')
    })
    if (sleepMs === null) return TIMERS_UNREADABLE
    await step.sleep('payment-window', sleepMs)
    return await step.run('expire-if-still-awaiting-payment', async () =>
      runExpirySweep(createServiceClient()),
    )
  },
)

/**
 * Timeout de verificación de prepago (legacy): conservado por compatibilidad.
 */
export const orderPrepayTimeout: InngestFunction.Any = inngest.createFunction(
  {
    id: 'order-prepay-timeout',
    name: 'Auto-cancelar prepago sin comprobante',
    triggers: [{ event: EVENT_ORDER_PREPAY }],
  },
  async ({ event, step }) => {
    const { orderId, sleepMs: override } = event.data as OrderPrepayData
    const sleepMs = await step.run('resolve-deadline', async () => {
      if (typeof override === 'number') return override
      return wakeDelayMs(await readTimerSettings(createServiceClient()), 'proof_review')
    })
    if (sleepMs === null) return TIMERS_UNREADABLE
    await step.sleep('prepay-window', sleepMs)
    return await step.run('expire-if-still-validando', async () => {
      const svc = createServiceClient()
      const { data, error } = await svc.rpc('expire_order', {
        p_order_id: orderId,
        p_reason: 'prepay_timeout',
      })
      if (error) throw new Error(error.message)
      return data
    })
  },
)

/**
 * Timeout de transferencia entre motorizados: si el dueño no responde dentro de
 * `timers.transferTtlSeconds` (60s), la solicitud caduca y el pedido se queda
 * con su motorizado original. El barrido `expire_order_transfers` es idempotente
 * y re-chequea bajo FOR UPDATE, así que convive con el cron failsafe de 1 min.
 */
export const transferRequestTimeout: InngestFunction.Any = inngest.createFunction(
  {
    id: 'transfer-request-timeout',
    name: 'Expiración de solicitud de traspaso',
    triggers: [{ event: EVENT_TRANSFER_REQUESTED }],
  },
  async ({ event, step }) => {
    const { sleepMs: override } = event.data as TransferRequestedData
    const sleepMs = await step.run('resolve-deadline', async () => {
      if (typeof override === 'number') return override
      const svc = createServiceClient()
      const { data } = await svc.from('app_settings').select('value').eq('key', 'timers').single()
      const seconds =
        (data?.value as { transferTtlSeconds?: number } | null)?.transferTtlSeconds ?? 30
      // +2s de gracia: la expiración exacta la decide la BD (expires_at).
      return (seconds + 2) * 1_000
    })
    await step.sleep('transfer-window', sleepMs)
    return await step.run('expire-due-transfers', async () => {
      const svc = createServiceClient()
      const { data, error } = await svc.rpc('expire_order_transfers')
      if (error) throw new Error(error.message)
      return { expired: data }
    })
  },
)

/**
 * Fallback de revisión de prepago tras 24 horas sin apelación del cliente.
 * Utiliza idempotencia por orderId+cancelledAt, sleepUntil con la fecha exacta
 * de cancelled_at + 24h, e invocación a la RPC transaccional create_fallback_appeal_review.
 */
export const orderProofRejectedFallback: InngestFunction.Any = inngest.createFunction(
  {
    id: 'order-proof-rejected-fallback',
    name: 'Fallback de revisión de prepago tras 24h sin apelación',
    idempotency: 'event.data.orderId + "-" + event.data.cancelledAt',
    triggers: [{ event: EVENT_ORDER_PROOF_REJECTED_FINAL }],
    cancelOn: [{ event: EVENT_ORDER_APPEAL_CREATED, match: 'data.orderId' }],
  },
  async ({ event, step }) => {
    const { orderId, cancelledAt } = event.data

    const deadline = new Date(new Date(cancelledAt).getTime() + 24 * 60 * 60 * 1000)
    await step.sleepUntil('wait-24h-appeal-deadline', deadline)

    return await step.run('execute-fallback-rpc', async () => {
      const svc = createServiceClient()
      const { data, error } = await svc.rpc('create_fallback_appeal_review', {
        p_order_id: orderId,
      })

      if (error) {
        // Excepción explícita para forzar reintento del step en Inngest si la BD falla por red o sistema
        throw new Error(`Inngest Fallback RPC Error [${error.code}]: ${error.message}`)
      }

      return data
    })
  },
)

/**
 * Timeout de aceptación de Tindivo Entregas: si ningún motorizado la acepta
 * dentro de `timers.courierAcceptMinutes` (15), se auto-cancela con
 * `no_driver`. Mismo patrón que `orderAcceptanceTimeout`: `sleepMs` solo lo
 * usan los tests, y `expire_courier_orders()` re-chequea el estado bajo la
 * misma condición (`status='requested'`) — si el motorizado aceptó justo al
 * saltar el timer, no cancela.
 */
export const courierAcceptanceTimeout: InngestFunction.Any = inngest.createFunction(
  {
    id: 'courier-order-acceptance-timeout',
    name: 'Auto-cancelar entrega no aceptada (Tindivo Entregas)',
    triggers: [{ event: EVENT_COURIER_ORDER_CREATED }],
  },
  async ({ event, step }) => {
    // `courierOrderId` viaja en el evento para el panel de Inngest (saber a
    // qué solicitud corresponde cada ejecución) pero no hace falta leerlo
    // aquí: `expire_courier_orders()` barre por estado, no por id.
    const { sleepMs: override } = event.data as CourierOrderCreatedData

    const sleepMs = await step.run('resolve-deadline', async () => {
      if (typeof override === 'number') return override
      const svc = createServiceClient()
      const { data } = await svc.from('app_settings').select('value').eq('key', 'timers').single()
      const minutes =
        (data?.value as { courierAcceptMinutes?: number } | null)?.courierAcceptMinutes ?? 15
      return minutes * 60_000
    })

    await step.sleep('courier-acceptance-window', sleepMs)

    return await step.run('expire-if-still-requested', async () => {
      const svc = createServiceClient()
      // `expire_courier_orders` barre TODAS las solicitudes vencidas, no solo
      // ésta — es el mismo failsafe idempotente del cron, así que llamarlo
      // aquí no duplica cancelaciones: la segunda vez que corra sobre esta
      // fila ya no la encuentra en `requested`.
      const { data, error } = await svc.rpc('expire_courier_orders')
      if (error) throw new Error(error.message)
      return { expired: data }
    })
  },
)

/**
 * Cron reconciliador de Transactional Outbox ejecutado cada 5 minutos.
 */
export const processOutboxEventsCron: InngestFunction.Any = inngest.createFunction(
  {
    id: 'process-outbox-events-cron',
    name: 'Reconciliador de Transactional Outbox cada 5 min',
    triggers: [{ cron: '*/5 * * * *' }],
  },
  async ({ step }) => {
    return await step.run('process-pending-outbox-events', async () => {
      const count = await processPendingOutboxEvents()
      return { processed: count }
    })
  },
)

/**
 * D-44, comprobantes a los 90 días: cada madrugada (04:30 en Lima, fuera de horario) borra los
 * archivos y las referencias de las cuentas borradas hace más del plazo. La lógica está en
 * `packages/backend` (módulo `retention`); aquí solo se dispara.
 */
export const purgeDeletedAccountProofsCron: InngestFunction.Any = inngest.createFunction(
  {
    id: 'purge-deleted-account-proofs-cron',
    name: 'Purga de comprobantes de cuentas borradas (90 días)',
    triggers: [{ cron: 'TZ=America/Lima 30 4 * * *' }],
  },
  async ({ step }) => {
    return await step.run('purge-deleted-account-proofs', async () => {
      ensureBackendConfigured()
      const { retention, proofStorage, logger } = getDeps()
      return await purgeDeletedAccountProofs({
        retention,
        storage: proofStorage,
        logger: logger.child('retention'),
      })
    })
  },
)

/**
 * Plazos de conservación (migración 0284): cada madrugada (04:45 en Lima, después de la purga
 * de comprobantes) purga o anonimiza lo vencido de cada categoría. Una categoría que falla se
 * registra y las demás siguen; el resumen trae cuántas filas tocó cada una. La lógica está en
 * `packages/backend` (módulo `retention`); aquí solo se dispara.
 */
export const applyDataRetentionCron: InngestFunction.Any = inngest.createFunction(
  {
    id: 'apply-data-retention-cron',
    name: 'Plazos de conservación de datos (diario)',
    triggers: [{ cron: 'TZ=America/Lima 45 4 * * *' }],
  },
  async ({ step }) => {
    return await step.run('apply-data-retention', async () => {
      ensureBackendConfigured()
      const { dataRetention, proofStorage, logger } = getDeps()
      return await applyRetentionPolicy({
        retention: dataRetention,
        storage: proofStorage,
        logger: logger.child('retention'),
      })
    })
  },
)

/** Registro de funciones servidas por el endpoint /api/inngest. */
export const functions: InngestFunction.Any[] = [
  orderAcceptanceTimeout,
  orderValidationTimeout,
  orderPrepayTimeout,
  transferRequestTimeout,
  orderProofRejectedFallback,
  courierAcceptanceTimeout,
  processOutboxEventsCron,
  purgeDeletedAccountProofsCron,
  applyDataRetentionCron,
]
