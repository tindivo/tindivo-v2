import type { TypedSupabaseClient } from '@tindivo/supabase'
import { describe, expect, it } from 'vitest'
import { readTimerSettings, readTimers, WAIT_TIMER_TEXT_COLUMNS } from './travel-settings'

const dbQue = (r: { data: unknown; error: unknown }, selects: string[] = []) =>
  ({
    from: () => ({
      select: (columns: string) => {
        selects.push(columns)
        return { eq: () => ({ maybeSingle: async () => r }) }
      },
    }),
  }) as unknown as TypedSupabaseClient

describe('readTimers distingue «sin fila» de «no se pudo leer»', () => {
  it('sin fila: null (valen los respaldos del cron)', async () => {
    expect(await readTimers(dbQue({ data: null, error: null }))).toBeNull()
  })
  it('lectura fallida: undefined (no se sabe qué plazo aplica la base)', async () => {
    expect(await readTimers(dbQue({ data: null, error: { message: 'caído' } }))).toBeUndefined()
  })
  it('con fila: el valor tal cual', async () => {
    expect(
      await readTimers(dbQue({ data: { value: { acceptanceMinutes: 8 } }, error: null })),
    ).toEqual({
      acceptanceMinutes: 8,
    })
  })
})

/**
 * Revisión ajena de CAX-B-001: el cron lee `(v_timers ->> clave)::int`. `JSON.parse` convierte `8.0` en `8` y borra
 * la forma que hace abortar al cron; por eso los cuatro plazos se piden a PostgREST como el texto exacto de `->>`.
 */
describe('readTimerSettings lee los cuatro plazos como el texto de `->>`', () => {
  it('pide cada clave con `value->>clave`, además del valor entero', async () => {
    const selects: string[] = []
    await readTimerSettings(dbQue({ data: null, error: null }, selects))
    expect(selects).toHaveLength(1)
    const columns = selects[0]?.split(',') ?? []
    expect(columns).toContain('value')
    for (const key of [
      'acceptanceMinutes',
      'paymentMinutes',
      'validationMinutes',
      'prepayVerificationMinutes',
    ]) {
      expect(columns).toContain(`${key}:value->>${key}`)
      expect(WAIT_TIMER_TEXT_COLUMNS.split(',')).toContain(`${key}:value->>${key}`)
    }
  })

  it('devuelve el valor y los cuatro textos tal como llegan; uno que falta es null', async () => {
    const row = {
      value: { acceptanceMinutes: 8, travelMinutesMin: 20 },
      acceptanceMinutes: '8.0',
      paymentMinutes: '15',
      validationMinutes: null,
    }
    expect(await readTimerSettings(dbQue({ data: row, error: null }))).toEqual({
      value: { acceptanceMinutes: 8, travelMinutesMin: 20 },
      waitTexts: {
        acceptanceMinutes: '8.0',
        paymentMinutes: '15',
        validationMinutes: null,
        prepayVerificationMinutes: null,
      },
    })
  })

  it('sin fila: null; lectura fallida: undefined', async () => {
    expect(await readTimerSettings(dbQue({ data: null, error: null }))).toBeNull()
    expect(
      await readTimerSettings(dbQue({ data: null, error: { message: 'caído' } })),
    ).toBeUndefined()
  })
})
