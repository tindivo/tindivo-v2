import { describe, expect, it } from 'vitest'
import { effectivePayment } from '../payment-choice'

const yape = { intent: 'pending_yape', cash: 'exact', cashCustom: '' } as const

describe('effectivePayment', () => {
  it('sin tocar nada arranca en efectivo', () => {
    expect(effectivePayment({ choice: null, mustPrepay: false, wasForced: false })).toBe(
      'pending_cash',
    )
  })

  it('manda lo que eligió el cliente', () => {
    expect(effectivePayment({ choice: yape, mustPrepay: false, wasForced: false })).toBe(
      'pending_yape',
    )
  })

  it('la obligación de prepagar gana, y al levantarse vuelve lo elegido', () => {
    expect(effectivePayment({ choice: yape, mustPrepay: true, wasForced: false })).toBe('prepaid')
    expect(effectivePayment({ choice: yape, mustPrepay: false, wasForced: true })).toBe(
      'pending_yape',
    )
  })

  it('a quien no eligió y ya vio el prepago marcado no se le pasa solo a efectivo', () => {
    expect(effectivePayment({ choice: null, mustPrepay: false, wasForced: true })).toBe('prepaid')
  })
})
