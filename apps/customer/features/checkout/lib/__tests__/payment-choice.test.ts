import { describe, expect, it } from 'vitest'
import { effectivePayment } from '../payment-choice'

const yape = { intent: 'pending_yape', cash: 'exact', cashCustom: '' } as const

describe('effectivePayment', () => {
  it('sin tocar nada arranca en efectivo', () => {
    expect(effectivePayment(null, false)).toBe('pending_cash')
  })

  it('manda lo que eligió el cliente', () => {
    expect(effectivePayment(yape, false)).toBe('pending_yape')
  })

  it('la obligación de prepagar gana a lo elegido', () => {
    expect(effectivePayment(yape, true)).toBe('prepaid')
    expect(effectivePayment(null, true)).toBe('prepaid')
  })
})
