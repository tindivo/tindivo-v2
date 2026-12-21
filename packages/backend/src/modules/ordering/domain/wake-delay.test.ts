import { describe, expect, it } from 'vitest'
import type { WaitTimerTexts } from './current-wait'
import { wakeDelayMs } from './wake-delay'

/**
 * Decisión de Fable (2026-12-20), cambio B: el despertador de Inngest duerme el plazo que aplica el cron, leído igual
 * que `currentWait` (`waitMinutesOf` sobre los textos de `->>`). Ya no hay un `?? 8` propio.
 */
const TEXTS: WaitTimerTexts = {
  acceptanceMinutes: '8',
  paymentMinutes: '15',
  validationMinutes: '8',
  prepayVerificationMinutes: '10',
}
const settings = (extra: Partial<WaitTimerTexts> = {}) => ({ waitTexts: { ...TEXTS, ...extra } })
const MIN = 60_000

describe('wakeDelayMs: cuánto duerme el despertador de Inngest', () => {
  it('clave ausente: el respaldo del cron (aceptación 5, no 8)', () => {
    expect(wakeDelayMs(settings({ acceptanceMinutes: null }), 'acceptance')).toBe(5 * MIN)
  })

  it('sin fila de timers: los respaldos del cron en los cuatro relojes', () => {
    expect(wakeDelayMs(null, 'acceptance')).toBe(5 * MIN)
    expect(wakeDelayMs(null, 'payment')).toBe(15 * MIN)
    expect(wakeDelayMs(null, 'validation')).toBe(5 * MIN)
    expect(wakeDelayMs(null, 'proof_review')).toBe(10 * MIN)
  })

  it("`'12'` → 12 minutos", () => {
    expect(wakeDelayMs(settings({ acceptanceMinutes: '12' }), 'acceptance')).toBe(12 * MIN)
  })

  it('cada reloj duerme su propia clave', () => {
    expect(wakeDelayMs(settings(), 'payment')).toBe(15 * MIN)
    expect(wakeDelayMs(settings(), 'validation')).toBe(8 * MIN)
    expect(wakeDelayMs(settings(), 'proof_review')).toBe(10 * MIN)
  })

  it.each([
    ['x', 'validationMinutes'],
    ['8.0', 'paymentMinutes'],
    ['x', 'acceptanceMinutes'],
  ] as const)("`'%s'` en %s: el cron abortaría → null (no se duerme)", (value, key) => {
    expect(wakeDelayMs(settings({ [key]: value }), 'acceptance')).toBeNull()
  })

  it('cero o negativo → 0: el barrido cancela en cuanto despierta', () => {
    expect(wakeDelayMs(settings({ acceptanceMinutes: '0' }), 'acceptance')).toBe(0)
    expect(wakeDelayMs(settings({ acceptanceMinutes: '-3' }), 'acceptance')).toBe(0)
  })

  it('lectura fallida (`undefined`) → lanza, para que Inngest reintente', () => {
    expect(() => wakeDelayMs(undefined, 'acceptance')).toThrow()
  })
})
