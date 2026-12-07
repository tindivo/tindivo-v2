import { describe, expect, it } from 'vitest'
import { orderRejectionCode } from './order-rejection'

describe('orderRejectionCode', () => {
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
      'El vuelto requerido (S/70.00) supera el vuelto disponible esta noche (S/50).',
      'cash_amount_invalid',
    ],
  ])('%s -> %s', (message, code) => {
    expect(orderRejectionCode(message)).toBe(code)
  })

  it('un mensaje que no se reconoce sigue siendo validation_error', () => {
    expect(orderRejectionCode('Modificador no valido para este item')).toBe('validation_error')
    expect(orderRejectionCode('Ya tienes un pedido activo en este restaurante.')).toBe(
      'validation_error',
    )
  })
})
