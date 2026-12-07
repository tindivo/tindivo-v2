import { DomainError } from '@tindivo/core'
import type { TypedSupabaseClient } from '@tindivo/supabase'
import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import {
  CreationRecordReadError,
  findStoredCreation,
  readCreationRecord,
  withIdempotency,
} from '../idempotency'

type Resultado = { data: unknown; error: unknown }

/** Cliente falso: cada tabla responde lo que se le diga y se anota cuáles se consultaron. */
function clienteFalso(respuestas: Record<string, Resultado>) {
  const consultadas: string[] = []
  const client = {
    from(tabla: string) {
      consultadas.push(tabla)
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => respuestas[tabla],
      }
      return builder
    },
  } as unknown as TypedSupabaseClient
  return { client, consultadas }
}

const ARGS = {
  userId: '11111111-1111-4111-8111-111111111111',
  scope: 'create_order' as const,
  key: '22222222-2222-4222-8222-222222222222',
}
const FALLO = { data: null, error: { code: '57014', message: 'timeout del proveedor' } }
const SIN_FILA = { data: null, error: null }
const futuro = () => new Date(Date.now() + 3_600_000).toISOString()
const pasado = () => new Date(Date.now() - 3_600_000).toISOString()
const filaNueva = (expires_at: string) => ({
  data: { request_hash: 'h', response: { id: 'x' }, resource_id: null, expires_at },
  error: null,
})

describe('readCreationRecord · un fallo de lectura no es «no hay clave»', () => {
  it('(a) la consulta nueva falla: lanza y no consulta la legada', async () => {
    const { client, consultadas } = clienteFalso({
      creation_idempotency: FALLO,
      idempotency_keys: SIN_FILA,
    })
    const err = await readCreationRecord(client, ARGS).catch((e) => e)
    expect(err).toBeInstanceOf(CreationRecordReadError)
    expect(err.cause).toBe(FALLO.error)
    expect(err.message).not.toContain('timeout del proveedor')
    expect(consultadas).toEqual(['creation_idempotency'])
  })

  it('(b) la nueva no trae fila y la legada falla: lanza', async () => {
    const { client } = clienteFalso({ creation_idempotency: SIN_FILA, idempotency_keys: FALLO })
    await expect(readCreationRecord(client, ARGS)).rejects.toBeInstanceOf(CreationRecordReadError)
  })

  it('(c) la nueva trae una fila vencida y la legada falla: lanza', async () => {
    const { client } = clienteFalso({
      creation_idempotency: filaNueva(pasado()),
      idempotency_keys: FALLO,
    })
    await expect(readCreationRecord(client, ARGS)).rejects.toBeInstanceOf(CreationRecordReadError)
  })

  it('(d) las dos fallan: lanza', async () => {
    const { client } = clienteFalso({ creation_idempotency: FALLO, idempotency_keys: FALLO })
    await expect(readCreationRecord(client, ARGS)).rejects.toBeInstanceOf(CreationRecordReadError)
  })

  it('(e) la nueva vigente se devuelve sin consultar la legada', async () => {
    const { client, consultadas } = clienteFalso({
      creation_idempotency: filaNueva(futuro()),
      idempotency_keys: FALLO,
    })
    await expect(readCreationRecord(client, ARGS)).resolves.toMatchObject({
      state: 'completed',
      requestHash: 'h',
      response: { id: 'x' },
    })
    expect(consultadas).toEqual(['creation_idempotency'])
  })

  it('(f) las dos sin fila y sin error: null', async () => {
    const { client, consultadas } = clienteFalso({
      creation_idempotency: SIN_FILA,
      idempotency_keys: SIN_FILA,
    })
    await expect(readCreationRecord(client, ARGS)).resolves.toBeNull()
    expect(consultadas).toEqual(['creation_idempotency', 'idempotency_keys'])
  })
})

describe('findStoredCreation · la incertidumbre se propaga', () => {
  it('(g) un fallo de lectura no se vuelve null (crear a ciegas)', async () => {
    const { client } = clienteFalso({ creation_idempotency: SIN_FILA, idempotency_keys: FALLO })
    await expect(findStoredCreation(client, { ...ARGS, requestHash: 'h' })).rejects.toBeInstanceOf(
      CreationRecordReadError,
    )
  })
})

describe('withIdempotency · el handler que falla no deja la clave colgada', () => {
  const args = { key: 'k', scope: 'fraud_claim', userId: 'u', requestHash: 'h' }

  /** Anota las operaciones sobre `idempotency_keys` y puede fallar el `update`. */
  function clienteConReserva(opts: { updateFalla?: boolean } = {}) {
    const ops: string[] = []
    const filtros: string[] = []
    const client = {
      from() {
        // `eq` encadena y, a la vez, se puede esperar: una promesa que también tiene `eq`.
        const chain = (op: string, error: unknown = null) => {
          ops.push(op)
          const eq = (
            col?: string,
            val?: unknown,
          ): Promise<{ error: unknown }> & { eq: typeof eq; select: () => unknown } => {
            if (col !== undefined) filtros.push(`${op}:${col}=${String(val)}`)
            return Object.assign(Promise.resolve({ error }), {
              eq,
              select: async () => ({ data: [{ key: 'k' }], error: null }),
            })
          }
          return { eq, select: async () => ({ data: [{ key: 'k' }], error: null }) }
        }
        return {
          upsert: () => chain('claim'),
          delete: () => chain('delete'),
          update: () => chain('update', opts.updateFalla ? { message: 'caída' } : null),
        }
      },
    } as unknown as TypedSupabaseClient
    return { client, ops, filtros }
  }

  it('un rechazo determinista (DomainError, Zod, P0001, 23xxx) libera SOLO la reserva de este usuario', async () => {
    const rechazos = [
      new DomainError('no', 'validation_error'),
      new ZodError([]),
      Object.assign(new Error('rpc'), { code: 'P0001' }),
      Object.assign(new Error('rpc'), { code: '23505' }),
      { code: '42501', message: 'permiso' },
    ]
    for (const boom of rechazos) {
      const { client, ops, filtros } = clienteConReserva()
      await expect(
        withIdempotency(client, args, async () => {
          throw boom
        }),
      ).rejects.toBe(boom)
      expect(ops).toEqual(['claim', 'delete'])
      expect(filtros).toEqual([
        'delete:key=k',
        'delete:scope=fraud_claim',
        'delete:user_id=u',
        'delete:status=reserved',
      ])
    }
  })

  it('un error incierto (red, timeout, sin código) NO libera: el reintento seguirá dando 409', async () => {
    const inciertos = [
      new Error('fetch failed'),
      Object.assign(new Error('timeout'), { code: '57014' }),
      'cadena',
    ]
    for (const boom of inciertos) {
      const { client, ops } = clienteConReserva()
      await expect(
        withIdempotency(client, args, async () => {
          throw boom
        }),
      ).rejects.toBe(boom)
      expect(ops).toEqual(['claim'])
    }
  })

  it('si el handler responde, completa la clave y devuelve la respuesta', async () => {
    const { client, ops } = clienteConReserva()
    const r = await withIdempotency(client, args, async () => ({ status: 201, body: { ok: 1 } }))
    expect(r).toEqual({ status: 201, body: { ok: 1 }, replayed: false })
    expect(ops).toEqual(['claim', 'update'])
  })

  it('si el update a completed falla, lo reintenta una vez y no oculta la respuesta', async () => {
    const { client, ops } = clienteConReserva({ updateFalla: true })
    const r = await withIdempotency(client, args, async () => ({ status: 201, body: { ok: 1 } }))
    expect(r.status).toBe(201)
    expect(ops).toEqual(['claim', 'update', 'update'])
  })
})
