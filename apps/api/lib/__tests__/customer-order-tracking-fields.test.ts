import { currentWaitOf } from '@tindivo/backend/ordering'
import { CustomerOrderDetailSchema } from '@tindivo/contracts/openapi'
import { describe, expect, it } from 'vitest'
import { type OrderDetailRow, toOrderDetailDto, waitOrderOf } from '../mappers/customer-orders'

/**
 * Capacidad `seguimiento`: lo que el servidor le da al cliente para el tiempo y el motorizado.
 * CA-TRK-08: el cliente nunca recibe el teléfono del motorizado, ni con él en la puerta.
 * CA-TRK-04 y CA-TRK-05: las horas de inicio de los plazos y el trayecto viajan como campos opcionales.
 */

function row(extra: Partial<OrderDetailRow> = {}): OrderDetailRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    short_id: 'ABCD2345',
    order_number: 7,
    status: 'pending_acceptance',
    delivery_method: 'delivery',
    payment_intent: 'pending_cash',
    cancel_reason: null,
    business_id: '22222222-2222-4222-8222-222222222222',
    order_amount: 20,
    delivery_fee: 3,
    created_at: '2026-11-16T15:00:00.000Z',
    delivered_at: null,
    customer_order_items: [],
    customer_notes: null,
    delivery_address: null,
    delivery_reference: null,
    delivery_coordinates_lat: null,
    delivery_coordinates_lng: null,
    client_pays_with: null,
    change_to_give: null,
    estimated_ready_at: null,
    arrived_at_customer_at: null,
    proof_attempt: 0,
    payment_verified_at: null,
    payment_proof_status: null,
    driver_id: null,
    pending_acceptance_at: '2026-11-16T15:01:00.000Z',
    validating_at: null,
    awaiting_payment_at: null,
    validation_context: null,
    updated_at: '2026-11-16T15:00:30.000Z',
    ...extra,
  }
}

const TRAVEL = { min: 20, max: 25 }
// El motorizado como lo lee la base: con teléfono. El mapeo no debe dejarlo pasar.
const CARLOS = { name: 'Carlos Ramírez', phone: '+51987654321' }

describe('el motorizado en el detalle del pedido del cliente', () => {
  it('CA-TRK-08 con el motorizado en la puerta, el teléfono viaja en null', () => {
    const dto = toOrderDetailDto(
      row({ arrived_at_customer_at: '2026-11-16T15:30:00.000Z' }),
      'La Florencia',
      CARLOS,
      TRAVEL,
      null,
    )
    expect(dto.driver).toEqual({ name: 'Carlos Ramírez', phone: null })
    expect(JSON.stringify(dto)).not.toContain('987654321')
  })

  it('CA-TRK-08 antes de llegar tampoco hay teléfono', () => {
    const dto = toOrderDetailDto(row(), 'La Florencia', CARLOS, TRAVEL, null)
    expect(dto.driver?.phone).toBeNull()
  })

  it('CA-TRK-08 sin motorizado, driver es null', () => {
    expect(toOrderDetailDto(row(), 'La Florencia', null, TRAVEL, null).driver).toBeNull()
  })
})

describe('los plazos y el trayecto en el detalle del pedido', () => {
  it('CA-TRK-05 lleva la hora de entrada a aceptación y a validación', () => {
    const dto = toOrderDetailDto(
      row({ validating_at: '2026-11-16T15:00:30.000Z' }),
      'La Florencia',
      null,
      TRAVEL,
      null,
    )
    expect(dto.pendingAcceptanceAt).toBe('2026-11-16T15:01:00.000Z')
    expect(dto.validatingAt).toBe('2026-11-16T15:00:30.000Z')
  })

  it('CA-TRK-04 lleva el trayecto como rango, o null si no hay ajuste', () => {
    expect(toOrderDetailDto(row(), null, null, TRAVEL, null).travelMinutes).toEqual({
      min: 20,
      max: 25,
    })
    expect(toOrderDetailDto(row(), null, null, null, null).travelMinutes).toBeNull()
  })

  it('CA-TRK-04 la respuesta cumple el contrato OpenAPI', () => {
    const dto = toOrderDetailDto(row(), 'La Florencia', null, TRAVEL, null)
    expect(CustomerOrderDetailSchema.safeParse(dto).success).toBe(true)
  })
})

describe('los instantes y el trayecto del detalle', () => {
  it('CA-TRK-05 los instantes con +00:00 salen en UTC con Z', () => {
    const dto = toOrderDetailDto(
      row({
        pending_acceptance_at: '2026-11-16T15:01:00.123456+00:00',
        validating_at: '2026-11-16T10:00:30-05:00',
      }),
      null,
      null,
      null,
      null,
    )
    expect(dto.pendingAcceptanceAt).toBe('2026-11-16T15:01:00.123Z')
    expect(dto.validatingAt).toBe('2026-11-16T15:00:30.000Z')
    expect(
      toOrderDetailDto(row({ pending_acceptance_at: null }), null, null, null, null)
        .pendingAcceptanceAt,
    ).toBeNull()
  })
})

describe('el plazo que corre (`currentWait`) en el detalle del pedido', () => {
  // Como los da `value->>clave` (`readTimerSettings`): el texto que lee el cron.
  const TIMERS = {
    acceptanceMinutes: '8',
    validationMinutes: '8',
    paymentMinutes: '15',
    prepayVerificationMinutes: '10',
  }
  const NOW = new Date('2026-11-16T15:05:00.000Z')

  it('CUS-TRK-005 viaja anulable: sin plazo es null y el DTO sigue cumpliendo el contrato', () => {
    const r = row({ status: 'confirmed' })
    const wait = currentWaitOf(waitOrderOf(r), TIMERS, NOW)
    expect(wait).toBeNull()
    const dto = toOrderDetailDto(r, 'La Florencia', null, TRAVEL, wait)
    expect(dto.currentWait).toBeNull()
    expect(CustomerOrderDetailSchema.safeParse(dto).success).toBe(true)
  })

  it('CUS-TRK-005 lleva el plazo calculado desde las columnas del pedido', () => {
    const r = row({
      status: 'validando',
      payment_intent: 'pending_yape',
      validating_at: '2026-11-16T15:00:00+00:00',
    })
    const wait = currentWaitOf(waitOrderOf(r), TIMERS, NOW)
    const dto = toOrderDetailDto(r, 'La Florencia', null, TRAVEL, wait)
    expect(dto.currentWait).toEqual({
      kind: 'validation',
      startedAt: '2026-11-16T15:00:00.000Z',
      deadlineAt: '2026-11-16T15:08:00.000Z',
      totalMinutes: 8,
      remainingSeconds: 180,
    })
    expect(CustomerOrderDetailSchema.safeParse(dto).success).toBe(true)
  })

  // Cada columna de inicio con un instante distinto: si el mapeo cruza dos, el `startedAt` del estado lo delata.
  const STARTS = {
    created_at: '2026-11-16T15:00:00.000Z',
    validating_at: '2026-11-16T15:01:00.000Z',
    pending_acceptance_at: '2026-11-16T15:02:00.000Z',
    awaiting_payment_at: '2026-11-16T15:03:00.000Z',
    updated_at: '2026-11-16T15:04:00.000Z',
  }

  it.each([
    {
      estado: 'aceptación',
      extra: { status: 'pending_acceptance', payment_intent: 'pending_cash' },
      kind: 'acceptance',
      startedAt: STARTS.pending_acceptance_at,
      totalMinutes: 8,
    },
    {
      estado: 'pago',
      extra: { status: 'awaiting_payment', payment_intent: 'prepaid' },
      kind: 'payment',
      startedAt: STARTS.awaiting_payment_at,
      totalMinutes: 15,
    },
    {
      estado: 'validación',
      extra: {
        status: 'validando',
        payment_intent: 'pending_yape',
        validation_context: 'antifraud',
      },
      kind: 'validation',
      startedAt: STARTS.validating_at,
      totalMinutes: 8,
    },
    {
      estado: 'revisión del comprobante',
      extra: { status: 'validando', payment_intent: 'prepaid', validation_context: 'proof' },
      kind: 'proof_review',
      startedAt: STARTS.validating_at,
      totalMinutes: 10,
    },
  ])('CUS-TRK-005 $estado: el plazo sale de su columna de inicio y no de otra', (c) => {
    const r = row({ ...STARTS, ...c.extra } as Partial<OrderDetailRow>)
    const dto = toOrderDetailDto(
      r,
      'La Florencia',
      null,
      TRAVEL,
      currentWaitOf(waitOrderOf(r), TIMERS, NOW),
    )
    expect(dto.currentWait?.kind).toBe(c.kind)
    expect(dto.currentWait?.startedAt).toBe(c.startedAt)
    expect(dto.currentWait?.totalMinutes).toBe(c.totalMinutes)
    expect(CustomerOrderDetailSchema.safeParse(dto).success).toBe(true)
  })

  // CAX-B-001: el cron (0287) lee las cuatro claves al empezar; una ilegible lo aborta entero y un 0 sí se aplica.
  it('con otra clave de timers que `::int` no lee, el cron no cancela nada: sin plazo', () => {
    const r = row({ status: 'pending_acceptance', pending_acceptance_at: STARTS.created_at })
    const wait = currentWaitOf(waitOrderOf(r), { ...TIMERS, paymentMinutes: 'x' }, NOW)
    const dto = toOrderDetailDto(r, 'La Florencia', null, TRAVEL, wait)
    expect(dto.currentWait).toBeNull()
    expect(CustomerOrderDetailSchema.safeParse(dto).success).toBe(true)
  })

  it('con 0 minutos el plazo vence desde el inicio y el DTO sigue cumpliendo el contrato', () => {
    const r = row({ status: 'pending_acceptance', pending_acceptance_at: STARTS.created_at })
    const wait = currentWaitOf(waitOrderOf(r), { ...TIMERS, acceptanceMinutes: '0' }, NOW)
    const dto = toOrderDetailDto(r, 'La Florencia', null, TRAVEL, wait)
    expect(dto.currentWait).toEqual({
      kind: 'acceptance',
      startedAt: STARTS.created_at,
      deadlineAt: STARTS.created_at,
      totalMinutes: 0,
      remainingSeconds: 0,
    })
    expect(CustomerOrderDetailSchema.safeParse(dto).success).toBe(true)
  })
})
