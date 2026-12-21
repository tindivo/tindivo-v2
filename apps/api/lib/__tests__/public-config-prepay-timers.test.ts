/**
 * `prepayTimers` de GET /public/config: el respaldo con que el Android instalado cuenta la aceptación y el pago si la
 * API no manda `currentWait`. Revisión ajena de CAX-B-001: tiene que leer `app_settings.timers` como el cron
 * `cancel_expired_prepay_orders` (0287): las cuatro claves como el texto de `->>`, con sus respaldos, y `null` si el
 * cron abortaría. Sin base: el cliente de servicio se simula.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const estado: { filas: Record<string, unknown>[]; selects: string[] } = { filas: [], selects: [] }

vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from: () => ({
      select: (columnas: string) => {
        estado.selects.push(columnas)
        return { in: async () => ({ data: estado.filas, error: null }) }
      },
    }),
  }),
}))

import { GET } from '../../app/api/v1/public/config/route'

/** La fila de `timers` como la devuelve PostgREST: el valor parseado y los textos de `->>`. */
function filaTimers(textos: Record<string, string | null>, value: unknown = {}) {
  return {
    key: 'timers',
    value,
    acceptanceMinutes: null,
    paymentMinutes: null,
    validationMinutes: null,
    prepayVerificationMinutes: null,
    ...textos,
  }
}

const LEGIBLES = {
  acceptanceMinutes: '8',
  paymentMinutes: '15',
  validationMinutes: '8',
  prepayVerificationMinutes: '10',
}

async function prepayTimers() {
  const res = await GET(new Request('http://localhost/api/v1/public/config'))
  expect(res.status).toBe(200)
  return (await res.json()).data.prepayTimers
}

describe('GET /public/config · prepayTimers como lo aplica el cron', () => {
  beforeEach(() => {
    estado.filas = []
    estado.selects = []
  })

  it('pide los cuatro plazos como el texto de `->>`', async () => {
    estado.filas = [filaTimers(LEGIBLES)]
    await prepayTimers()
    for (const clave of Object.keys(LEGIBLES)) {
      expect(estado.selects[0]?.split(',')).toContain(`${clave}:value->>${clave}`)
    }
  })

  it('con las cuatro legibles: aceptación y pago', async () => {
    estado.filas = [filaTimers(LEGIBLES)]
    expect(await prepayTimers()).toEqual({ acceptanceMinutes: 8, paymentMinutes: 15 })
  })

  it('`validationMinutes = "x"`: el cron aborta y no hay plazo que contar → null', async () => {
    // El valor parseado diría 8 y 15; manda lo que lee el cron.
    estado.filas = [
      filaTimers(
        { ...LEGIBLES, validationMinutes: 'x' },
        { acceptanceMinutes: 8, paymentMinutes: 15, validationMinutes: 'x' },
      ),
    ]
    expect(await prepayTimers()).toBeNull()
  })

  it('`8.0` en jsonb (`->>` da `"8.0"`) → null, aunque `JSON.parse` lo deje en 8', async () => {
    estado.filas = [
      filaTimers(
        { ...LEGIBLES, acceptanceMinutes: '8.0' },
        { acceptanceMinutes: 8, paymentMinutes: 15 },
      ),
    ]
    expect(await prepayTimers()).toBeNull()
  })

  it('sin las claves de aceptación y pago: los respaldos del cron (5 y 15)', async () => {
    estado.filas = [filaTimers({ validationMinutes: '8', prepayVerificationMinutes: '10' })]
    expect(await prepayTimers()).toEqual({ acceptanceMinutes: 5, paymentMinutes: 15 })
  })

  it('sin fila de `timers`: los respaldos del cron (5 y 15)', async () => {
    expect(await prepayTimers()).toEqual({ acceptanceMinutes: 5, paymentMinutes: 15 })
  })

  it('una aceptación de 0: la app no sabe contarla → null, como hasta ahora', async () => {
    estado.filas = [filaTimers({ ...LEGIBLES, acceptanceMinutes: '0' })]
    expect(await prepayTimers()).toBeNull()
  })
})
