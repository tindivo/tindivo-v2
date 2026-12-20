import type { TypedSupabaseClient } from '@tindivo/supabase'
import { describe, expect, it } from 'vitest'
import { readTimers } from './travel-settings'

const dbQue = (r: { data: unknown; error: unknown }) =>
  ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => r }) }) }),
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
