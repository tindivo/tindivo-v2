import type { TypedSupabaseClient } from '@tindivo/supabase'
import { describe, expect, it } from 'vitest'
import { runExpirySweep } from './expiry-sweep'

/**
 * Decisión de Fable (2026-12-20), cambio A: Inngest ya no cancela por su cuenta (`expire_order`); en su paso final
 * despierta al mismo barrido del pg_cron, `cancel_expired_prepay_orders()`. Un solo escritor de cancelaciones por
 * tiempo.
 */
function svcQue(result: { data: unknown; error: unknown }) {
  const calls: unknown[][] = []
  const svc = {
    rpc: async (...args: unknown[]) => {
      calls.push(args)
      return result
    },
  } as unknown as TypedSupabaseClient
  return { svc, calls }
}

describe('runExpirySweep', () => {
  it('llama a cancel_expired_prepay_orders, sin argumentos, y devuelve cuántos canceló', async () => {
    const { svc, calls } = svcQue({ data: 3, error: null })
    expect(await runExpirySweep(svc)).toEqual({ cancelled: 3 })
    expect(calls).toEqual([['cancel_expired_prepay_orders']])
  })

  it('si la RPC falla (p. ej. una clave de timers ilegible), lanza su mensaje para que Inngest reintente', async () => {
    const { svc } = svcQue({
      data: null,
      error: { message: 'invalid input syntax for type integer: "x"' },
    })
    await expect(runExpirySweep(svc)).rejects.toThrow('invalid input syntax for type integer: "x"')
  })
})
