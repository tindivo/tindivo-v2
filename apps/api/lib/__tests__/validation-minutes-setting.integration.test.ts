/**
 * `timers.validationMinutes` = 8 (decisión de Jesús, 2026-12-05): el plazo que tiene el negocio para validar a un
 * cliente nuevo. Lo fija la 0305 sobre la semilla de 0006/0086 (que decía 5); las demás claves de `timers` no cambian.
 */
import { describe, expect, it } from 'vitest'
import { localClient as db } from './helpers/local-db'

describe('app_settings.timers.validationMinutes', () => {
  it('vale 8 y conserva el resto de los relojes', async () => {
    const { data, error } = await db
      .from('app_settings')
      .select('value')
      .eq('key', 'timers')
      .single()
    expect(error).toBeNull()
    const timers = data?.value as Record<string, unknown>
    expect(timers.validationMinutes).toBe(8)
    expect(timers).toMatchObject({
      acceptanceMinutes: expect.any(Number),
      prepayVerificationMinutes: expect.any(Number),
    })
  })
})
