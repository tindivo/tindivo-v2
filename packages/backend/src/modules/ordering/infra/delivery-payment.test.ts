import type { TypedSupabaseClient } from '@tindivo/supabase'
import { describe, expect, it } from 'vitest'
import {
  canConfirmDeliveryPayment,
  deliveryPaymentDomainError,
  prepayProofState,
  prepayTotalText,
  registerDeliveryPaymentProof,
} from './delivery-payment'
import { nextProofAttempt } from './proof-upload'

type Reply = { data: unknown; error: { code: string; hint?: string; message: string } | null }

function dbWith(replies: Record<string, Reply>) {
  const calls: string[] = []
  const db = {
    rpc: async (name: string) => {
      calls.push(name)
      return replies[name] ?? { data: null, error: null }
    },
  } as unknown as TypedSupabaseClient
  return { db, calls }
}

const NOT_PREPAID: Reply = {
  data: null,
  error: { code: 'P0001', hint: 'order_not_awaiting_proof', message: 'ya no espera' },
}
const NOT_SINGLE: Reply = {
  data: null,
  error: { code: 'P0001', hint: 'order_not_pending_yape', message: 'no es pago único' },
}

describe('el prepago sigue primero: el pago único solo entra cuando el prepago se niega', () => {
  it('un prepago que espera comprobante no consulta la RPC del pago único', async () => {
    const { db, calls } = dbWith({ prepay_proof_next_attempt: { data: 1, error: null } })
    expect(await nextProofAttempt(db, 'o', 'u')).toBe(1)
    expect(calls).toEqual(['prepay_proof_next_attempt'])
  })

  it('un pending_yape aceptado obtiene su intento de la RPC del pago único', async () => {
    const { db, calls } = dbWith({
      prepay_proof_next_attempt: NOT_PREPAID,
      delivery_payment_proof_next_attempt: { data: 2, error: null },
    })
    expect(await nextProofAttempt(db, 'o', 'u')).toBe(2)
    expect(calls).toEqual(['prepay_proof_next_attempt', 'delivery_payment_proof_next_attempt'])
  })

  it('si tampoco es pago único, vale la negativa del prepago (409)', async () => {
    const { db } = dbWith({
      prepay_proof_next_attempt: NOT_PREPAID,
      delivery_payment_proof_next_attempt: NOT_SINGLE,
    })
    await expect(nextProofAttempt(db, 'o', 'u')).rejects.toMatchObject({
      code: 'invalid_state_transition',
    })
  })

  it('el tercer intento del pago único es 403', async () => {
    const { db } = dbWith({
      prepay_proof_next_attempt: NOT_PREPAID,
      delivery_payment_proof_next_attempt: {
        data: null,
        error: { code: 'P0001', hint: 'proof_attempts_exhausted', message: 'tope' },
      },
    })
    await expect(nextProofAttempt(db, 'o', 'u')).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('registrar: null si no es pago único; replayed se propaga', async () => {
    expect(
      await registerDeliveryPaymentProof(
        dbWith({ register_delivery_payment_proof: NOT_SINGLE }).db,
        'o',
        'u',
        'p',
      ),
    ).toBeNull()
    expect(
      await registerDeliveryPaymentProof(
        dbWith({ register_delivery_payment_proof: { data: { replayed: true }, error: null } }).db,
        'o',
        'u',
        'p',
      ),
    ).toEqual({ replayed: true })
  })
})

/** Lo que responden PostgREST y Postgres cuando la función no existe. */
const falta = (funcion: string) => [
  {
    code: 'PGRST202',
    message: `Could not find the function public.${funcion}(p_order_id) in the schema cache`,
  },
  { code: '42883', message: `function public.${funcion}(p_order_id => uuid) does not exist` },
]

describe('con la base revertida, esta API sigue sirviendo (CAX-A2-005)', () => {
  it.each(
    falta('delivery_payment_proof_next_attempt'),
  )('$code al pedir el intento: la negativa del prepago', async (error) => {
    const { db } = dbWith({
      prepay_proof_next_attempt: NOT_PREPAID,
      delivery_payment_proof_next_attempt: { data: null, error },
    })
    await expect(nextProofAttempt(db, 'o', 'u')).rejects.toMatchObject({
      code: 'invalid_state_transition',
    })
  })

  it.each(
    falta('register_delivery_payment_proof'),
  )('$code al registrar: no es pago único', async (error) => {
    const { db } = dbWith({ register_delivery_payment_proof: { data: null, error } })
    expect(await registerDeliveryPaymentProof(db, 'o', 'u', 'p')).toBeNull()
  })

  it.each([
    ...falta('confirm_delivery_payment').map((e) => ({
      ...e,
      texto: /no se puede confirmar el pago/,
    })),
    ...falta('reject_delivery_payment_proof').map((e) => ({ ...e, texto: /no se puede revisar/ })),
  ])('$message: conflict para la cajera', ({ texto, ...error }) => {
    const e = deliveryPaymentDomainError(error)
    expect(e?.code).toBe('conflict')
    expect(e?.message).toMatch(texto)
  })

  it('que falte otra función no se disfraza', () => {
    for (const error of [...falta('advance_order'), ...falta('confirm_delivery_payment_v2')]) {
      expect(deliveryPaymentDomainError(error)).toBeNull()
    }
  })
})

describe('deliveryPaymentDomainError', () => {
  it.each([
    ['P0002', undefined, 'not_found'],
    ['P0001', 'proof_attempts_exhausted', 'forbidden'],
    ['P0001', 'order_closed', 'invalid_state_transition'],
    ['P0001', 'payment_already_confirmed', 'invalid_state_transition'],
    ['P0001', 'proof_in_review', 'invalid_state_transition'],
    ['P0001', 'invalid_proof_path', 'validation_error'],
    ['P0001', 'proof_file_missing', 'validation_error'],
  ])('%s/%s -> %s', (code, hint, expected) => {
    expect(deliveryPaymentDomainError({ code, hint: hint ?? null, message: 'm' })?.code).toBe(
      expected,
    )
  })

  // El rollback de la 0303 o la 0306 apaga la confirmación. Una llamada que ya había pasado el permiso recibe el
  // hint; las siguientes, el 42501 de Postgres.
  it.each([
    {
      code: 'P0001',
      hint: 'payment_confirmation_disabled',
      message: 'La confirmación está apagada',
    },
    { code: '42501', message: 'permission denied for function confirm_delivery_payment' },
  ])('con la confirmación apagada ($code) responde conflict con un texto para la cajera', (error) => {
    expect(deliveryPaymentDomainError(error)).toMatchObject({
      code: 'conflict',
      message:
        'Por ahora no se puede confirmar el pago desde aquí y no quedó confirmado. Si ya te llegó, llama al motorizado para que no lo cobre otra vez y avisa a Tindivo.',
    })
  })

  it.each([
    'permission denied for table orders',
    'permission denied for function reject_delivery_payment_proof',
    'permission denied for function confirm_delivery_payment_v2',
  ])('otro permiso denegado no se disfraza de confirmación apagada (%s)', (message) => {
    expect(deliveryPaymentDomainError({ code: '42501', message })).toBeNull()
  })

  it('un fallo que no es de negocio no se disfraza', () => {
    expect(deliveryPaymentDomainError({ code: '57014', message: 'timeout' })).toBeNull()
    expect(deliveryPaymentDomainError({ code: 'P0001', hint: 'otra', message: 'm' })).toBeNull()
  })
})

describe('prepayTotalText: el total del prepago se suma en céntimos enteros', () => {
  it('suma importe y envío con dos decimales', () => {
    expect(prepayTotalText('12.35', '2.00')).toBe('14.35')
  })
  it('no arrastra el error de coma flotante de 0.1 + 0.2', () => {
    expect(prepayTotalText('0.10', '0.20')).toBe('0.30')
  })
  it('un envío en cero deja el importe con dos decimales', () => {
    expect(prepayTotalText('10.00', '0.00')).toBe('10.00')
  })
  it('rellena los céntimos menores de diez', () => {
    expect(prepayTotalText('0.05', '0.00')).toBe('0.05')
  })
  it('respeta el máximo de numeric(10,2)', () => {
    expect(prepayTotalText('99999999.99', '0.00')).toBe('99999999.99')
  })
  it.each([
    ['NaN', Number.NaN],
    ['null', null],
    ['undefined', undefined],
    ['texto', 'abc'],
    ['cadena vacía', ''],
    ['un importe negativo', '-5.00'],
  ])('lanza si el importe es ilegible o el total negativo (%s)', (_nombre, importe) => {
    expect(() => prepayTotalText(importe, '1.00')).toThrow('Importe del pedido ilegible')
  })

  // CAX-B-003: los céntimos salen del texto decimal (`numeric::text`), dígito a dígito, sin `Number` ni `* 100`.
  describe('CAX-B-003 céntimos exactos desde el texto decimal de numeric(10,2)', () => {
    it.each([
      ['fracciones', '0.10', '0.20', '0.30'],
      ['un decimal', '2.5', '0.5', '3.00'],
      ['cero', '0.00', '0.00', '0.00'],
      ['el máximo de numeric(10,2)', '99999999.99', '0.00', '99999999.99'],
      ['dos máximos', '99999999.99', '99999999.99', '199999999.98'],
      ['un céntimo sobre cero', '0.00', '0.01', '0.01'],
    ])('%s: %s + %s = %s', (_caso, importe, envio, total) => {
      expect(prepayTotalText(importe, envio)).toBe(total)
    })

    it.each([
      ['más de dos decimales', '12.345'],
      ['por encima de numeric(10,2)', '100000000.00'],
      ['exponente', '1e2'],
      ['hexadecimal', '0x10'],
      ['espacios', ' 12.35'],
      ['signo más', '+12.35'],
      ['doble signo', '--1.00'],
      ['total negativo', '-0.01'],
      ['infinito', 'Infinity'],
      ['punto sin céntimos', '12.'],
      ['booleano', true],
    ])('lanza con un importe que numeric(10,2)::text no da (%s)', (_caso, importe) => {
      expect(() => prepayTotalText(importe, '0.00')).toThrow('Importe del pedido ilegible')
      expect(() => prepayTotalText('0.00', importe)).toThrow('Importe del pedido ilegible')
    })

    /**
     * Revisión ajena: solo el texto de `numeric::text`. Un número es lo que da PostgREST sin `::text`, ya pasado
     * por `JSON.parse`: si la ruta vuelve a mandar `order.order_amount`, falla aquí en vez de sumar en flotante.
     */
    it.each([
      ['12.35', 12.35],
      ['0', 0],
      ['0.1', 0.1],
    ])('lanza con un número en vez del texto (%s)', (_caso, importe) => {
      expect(() => prepayTotalText(importe, '0.00')).toThrow('Importe del pedido ilegible')
      expect(() => prepayTotalText('0.00', importe)).toThrow('Importe del pedido ilegible')
    })
  })

  /**
   * Revisión ajena: `numeric(10,2)` sin CHECK admite `-2.00`. Como antes de CAX-B-003, un componente puede ser
   * negativo y solo se rechaza un total negativo.
   */
  describe('un componente negativo vale si el total no lo es', () => {
    it.each([
      ['envío negativo', '5.00', '-2.00', '3.00'],
      ['importe negativo', '-2.00', '5.00', '3.00'],
      ['se anulan', '-2.50', '2.50', '0.00'],
      ['cero con signo', '-0.00', '0.00', '0.00'],
    ])('%s: %s + %s = %s', (_caso, importe, envio, total) => {
      expect(prepayTotalText(importe, envio)).toBe(total)
    })
    it('un total negativo lanza', () => {
      expect(() => prepayTotalText('-5.00', '1.00')).toThrow('Importe del pedido ilegible')
    })
  })
})

describe('canConfirmDeliveryPayment: solo es que sí cuando la función contesta', () => {
  const con = (error: { code: string; message: string } | null) =>
    canConfirmDeliveryPayment(dbWith({ confirm_delivery_payment: { data: null, error } }).db)

  it('«pedido no encontrado» es que la función está y se puede ejecutar', async () => {
    expect(await con({ code: 'P0002', message: 'Pedido no encontrado' })).toBe(true)
  })

  it.each([
    { code: '42501', message: 'permission denied for function confirm_delivery_payment' },
    ...falta('confirm_delivery_payment'),
  ])('$code $message: no', async (error) => {
    expect(await con(error)).toBe(false)
  })

  it.each([
    { code: '57014', message: 'canceling statement due to statement timeout' },
    { code: '42501', message: 'permission denied for table orders' },
    { code: '', message: 'TypeError: fetch failed' },
    null,
  ])('%j: no se sabe', async (error) => {
    expect(await con(error)).toBeNull()
  })
})

describe('prepayProofState: qué puede hacer el cliente con la captura', () => {
  const estado = (
    order: Parameters<typeof prepayProofState>[0],
    confirmable: boolean | null = true,
  ) => prepayProofState(order, confirmable)
  const base = {
    status: 'confirmed',
    payment_intent: 'pending_yape',
    delivery_method: 'delivery',
    proof_attempt: 0,
    payment_proof_status: null,
    payment_verified_at: null,
  }
  const aceptados = [
    'confirmed',
    'preparing',
    'waiting_driver',
    'heading_to_restaurant',
    'waiting_at_restaurant',
    'picked_up',
  ]

  it.each(aceptados)('pago único en %s sin ingreso: admite captura y es opcional', (status) => {
    for (const [proof_attempt, payment_proof_status] of [
      [0, null],
      [1, 'rejected'],
    ] as const) {
      const r = estado({ ...base, status, proof_attempt, payment_proof_status })
      expect(r.canUploadProof).toBe(true)
      expect(r.proofOptional).toBe(true)
    }
  })
  it('con la captura 1 todavía en revisión no admite la segunda (DA-30)', () => {
    const r = estado({ ...base, proof_attempt: 1, payment_proof_status: 'pending' })
    expect(r.canUploadProof).toBe(false)
  })
  it.each(['pending', 'delivered', 'cancelled'])('pago único en %s no admite captura', (status) => {
    const r = estado({ ...base, status })
    expect(r.canUploadProof).toBe(false)
    expect(r.proofOptional).toBe(true)
  })
  it('con el ingreso ya confirmado no admite captura', () => {
    const r = estado({ ...base, payment_verified_at: '2026-11-27T10:00:00Z' })
    expect(r.canUploadProof).toBe(false)
  })
  it('con dos intentos gastados no admite captura', () => {
    expect(estado({ ...base, proof_attempt: 2 }).canUploadProof).toBe(false)
  })
  it('un intento nulo cuenta como cero', () => {
    expect(estado({ ...base, proof_attempt: null }).canUploadProof).toBe(true)
  })
  it('prepago esperando el pago admite captura y es obligatoria', () => {
    const r = estado({
      ...base,
      payment_intent: 'prepaid',
      status: 'awaiting_payment',
    })
    expect(r.canUploadProof).toBe(true)
    expect(r.proofOptional).toBe(false)
  })
  it('prepago ya confirmado no admite captura', () => {
    const r = estado({ ...base, payment_intent: 'prepaid', status: 'confirmed' })
    expect(r.canUploadProof).toBe(false)
  })
  it('pago en efectivo no admite captura ni es opcional', () => {
    const r = estado({ ...base, payment_intent: 'pending_cash' })
    expect(r.canUploadProof).toBe(false)
    expect(r.proofOptional).toBe(false)
  })
  it('un pending_yape de recojo no es pago único', () => {
    const r = estado({ ...base, delivery_method: 'pickup' })
    expect(r.proofOptional).toBe(false)
    expect(r.canUploadProof).toBe(false)
  })
  it.each(aceptados)('sin poder confirmarse, el pago único en %s no se ofrece', (status) => {
    for (const payment_proof_status of [null, 'rejected']) {
      expect(estado({ ...base, status, payment_proof_status }, false)).toMatchObject({
        canUploadProof: false,
        proofOptional: false,
      })
    }
  })
  it('sin poder confirmarse, la captura ya enviada y el pago ya confirmado se siguen viendo', () => {
    const enviada = { ...base, proof_attempt: 1, payment_proof_status: 'pending' }
    expect(estado(enviada, false)).toMatchObject({ canUploadProof: false, proofOptional: true })
    const pagado = { ...base, payment_verified_at: '2026-11-27T10:00:00Z' }
    expect(estado(pagado, false)).toMatchObject({ canUploadProof: false, proofOptional: true })
  })
  it('si no se sabe, no se puede subir, pero la app sigue preguntando', () => {
    expect(estado(base, null)).toMatchObject({ canUploadProof: false, proofOptional: true })
  })
  it('el prepago obligatorio no depende de esa confirmación', () => {
    const prepago = { ...base, payment_intent: 'prepaid', status: 'awaiting_payment' }
    expect(estado(prepago, false)).toEqual(estado(prepago, true))
    expect(estado(prepago, false).canUploadProof).toBe(true)
  })
  it('paymentVerifiedAt sale en UTC con Z', () => {
    const r = estado({ ...base, payment_verified_at: '2026-11-27T10:00:00-05:00' })
    expect(r.paymentVerifiedAt).toBe('2026-11-27T15:00:00.000Z')
  })
  it('sin ingreso ni captura, paymentVerifiedAt y paymentProofStatus son null', () => {
    const r = estado(base)
    expect(r.paymentVerifiedAt).toBeNull()
    expect(r.paymentProofStatus).toBeNull()
  })
})
