import { describe, expect, it } from 'vitest'
import { changedTotal, orderRejectionReason, paymentBlockShortId } from './order-rejection'

describe('orderRejectionReason', () => {
  it.each([
    ['pickup_requires_prepaid', 'prepay_required'],
    [
      'Por razones operativas, no podemos procesar tu pedido en este momento. Escribenos para regularizar.',
      'account_blocked',
    ],
    ['Pago adelantado requerido para primer pedido.', 'prepay_required'],
    [
      'El total con envio (S/ 95.00) pasa de S/ 80.00, asi que el pago debe ser adelantado.',
      'prepay_required',
    ],
    ['El item "Lomo saltado" no esta disponible', 'item_unavailable'],
    ['El item "Lomo saltado" no se sirve en este turno', 'item_unavailable'],
    ['Dirección fuera de la zona de reparto establecida para San Jacinto', 'out_of_coverage'],
    [
      'El monto con que pagaras (S/ 10.00) no cubre el total del pedido (S/ 30.00)',
      'cash_amount_invalid',
    ],
    [
      'El billete máximo aceptado es S/100. Usa un billete menor o paga con Yape/Plin.',
      'cash_amount_invalid',
    ],
    [
      'El vuelto requerido (S/70.00) supera el vuelto disponible esta noche (S/50). Paga con un billete menor o usa Yape/Plin.',
      'cash_amount_invalid',
    ],
  ])('%s -> %s', (message, reason) => {
    expect(orderRejectionReason(message)).toBe(reason)
  })

  it('el pago mixto rechazado (0283:126) no es un plato no disponible', () => {
    expect(
      orderRejectionReason(
        'El pago mixto no está disponible en el canal de cliente. Elige efectivo, Yape/Plin o prepago.',
      ),
    ).toBeUndefined()
  })

  it('un plato con nombre raro no cambia la razón de otros mensajes', () => {
    for (const message of [
      'Hay una opción repetida en «Pago adelantado requerido para primer pedido.».',
      'Elige una opción de «x no esta disponible» en «Por razones operativas, no podemos procesar tu pedido».',
    ]) {
      expect(orderRejectionReason(message)).toBeUndefined()
    }
  })

  it('un mensaje que no se reconoce no lleva razón', () => {
    expect(orderRejectionReason('Modificador no valido para este item')).toBeUndefined()
    expect(orderRejectionReason('Ya tienes un pedido activo en este restaurante.')).toBeUndefined()
  })
})

describe('changedTotal (C1C-002, 0316)', () => {
  it('da el total de ahora solo con el mensaje y el detail exactos', () => {
    const details = 'total_changed:32.50'
    expect(changedTotal({ message: 'total_changed', details })).toBe('32.50')
    expect(changedTotal({ message: 'total_changed', details: null })).toBeUndefined()
    expect(changedTotal({ message: 'total_changed', details: `${details}0` })).toBeUndefined()
    expect(changedTotal({ message: 'otro', details })).toBeUndefined()
  })
})

describe('paymentBlockShortId (PB-1, 0304)', () => {
  it('el rechazo payment_block da el short_id del pedido que bloquea', () => {
    expect(
      paymentBlockShortId({ message: 'payment_block', details: 'payment_block:AB2CD3EF' }),
    ).toBe('AB2CD3EF')
  })

  it('sin el mensaje exacto, o sin un short_id válido en detail, no es un bloqueo por pago', () => {
    expect(paymentBlockShortId({ message: 'payment_block', details: null })).toBeUndefined()
    expect(
      paymentBlockShortId({ message: 'payment_block', details: 'payment_block:' }),
    ).toBeUndefined()
    expect(
      paymentBlockShortId({ message: 'payment_block', details: 'payment_block:AB2CD3EF:x' }),
    ).toBeUndefined()
    expect(
      paymentBlockShortId({ message: 'otro', details: 'payment_block:AB2CD3EF' }),
    ).toBeUndefined()
  })

  it('no es una razón por texto: el mensaje payment_block no pasa por orderRejectionReason', () => {
    expect(orderRejectionReason('payment_block')).toBeUndefined()
  })
})
