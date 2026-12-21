import { ApiError } from '@tindivo/api-client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * La cola sin conexión es del motorizado que encoló, no del navegador (seguimiento de D-005, R1 de la versión
 * final). Antes, si A dejaba una transición en cola, salía y entraba B, al volver la señal la cola la reenviaba con
 * el JWT de B.
 *
 * - `flushQueue` solo reenvía lo del dueño de la sesión; lo de otra cuenta se queda, sin enviarse ni borrarse.
 * - Sin sesión no se envía nada.
 * - Lo encolado por la versión anterior (sin `ownerId`) no se envía con ninguna sesión: se queda.
 */

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})
vi.stubGlobal('crypto', { randomUUID: () => `key-${Math.random().toString(16).slice(2)}` })

const { bindSessionOwner, sessionOwner } = await import('../session-scope')

/** Con qué token salió cada petición: la cola firma con el de una lectura de sesión de su dueño (D-005). */
const enviadasComo: (string | null)[] = []
const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
vi.mock('../api', () => ({
  apiWithToken: (token: string | null) => ({
    post: (...a: [string, unknown, string?]) => {
      enviadasComo.push(token)
      return post(...a)
    },
  }),
}))
// La sesión de Supabase es la que tenga `session-scope` en cada momento; su token es el `user.id`.
vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => {
        const id = sessionOwner()
        return { data: { session: id ? { user: { id }, access_token: id } : null } }
      },
    },
  }),
}))

const { flushQueue, postTransition } = await import('../transitions')
const { enqueue, getOptimistic, peekAll, queueSize, reconcileOptimistic, setOptimistic } =
  await import('../offline-queue')
const { listDiscardedDeliveries, resetDiscardedDeliveriesMemoryForTests } = await import(
  '../discarded-deliveries'
)

async function encolaSinSenal(orderId: string, action = 'pickup') {
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  expect(await postTransition(orderId, action, {})).toBe('queued')
}

beforeEach(() => {
  store.clear()
  post.mockReset()
  enviadasComo.length = 0
  resetDiscardedDeliveriesMemoryForTests()
  bindSessionOwner(null)
})

describe('la cola sin conexión es de quien encoló', () => {
  it('A encola, sale, entra B y vuelve la señal: nada sale con la sesión de B y lo de A sigue en la cola', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-a')
    enviadasComo.length = 0

    bindSessionOwner(null)
    await flushQueue()
    bindSessionOwner('driver-b')
    post.mockResolvedValue({})
    await flushQueue()

    expect(enviadasComo).toEqual([])
    expect(peekAll()).toEqual([
      expect.objectContaining({ orderId: 'order-a', ownerId: 'driver-a' }),
    ])
    // B no ve en el contador lo que es de A.
    expect(queueSize()).toBe(0)
  })

  it('A vuelve a entrar: se envía con su sesión y sale de la cola', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-a')
    const key = peekAll()[0]?.key
    enviadasComo.length = 0

    bindSessionOwner(null)
    bindSessionOwner('driver-b')
    await flushQueue()
    bindSessionOwner(null)
    bindSessionOwner('driver-a')
    post.mockResolvedValue({})
    await flushQueue()

    expect(enviadasComo).toEqual(['driver-a'])
    expect(post).toHaveBeenLastCalledWith(
      '/driver/orders/order-a/transition',
      { action: 'pickup' },
      key,
    )
    expect(peekAll()).toEqual([])
  })

  it('si la sesión cambia a media cola, lo que falta no sale con la sesión nueva', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-1')
    await encolaSinSenal('order-2')
    enviadasComo.length = 0

    post.mockImplementationOnce(async () => {
      bindSessionOwner(null)
      bindSessionOwner('driver-b')
      return {}
    })
    await flushQueue()

    expect(enviadasComo).toEqual(['driver-a'])
    expect(peekAll()).toEqual([expect.objectContaining({ orderId: 'order-2' })])
  })

  it('un elemento sin ownerId (versión anterior) no se envía con ninguna sesión, ni se borra ni avisa', async () => {
    enqueue({ key: 'viejo', orderId: 'order-v', action: 'deliver', params: {}, ts: 1 })
    setOptimistic('order-v', 'delivered', 'driver-a')

    bindSessionOwner('driver-a')
    post.mockRejectedValue(
      new ApiError({
        type: 'about:blank',
        title: 'invalid_state_transition',
        status: 409,
        code: 'invalid_state_transition',
        detail: 'x',
      }),
    )
    await flushQueue()

    expect(enviadasComo).toEqual([])
    expect(peekAll()).toEqual([expect.objectContaining({ key: 'viejo' })])
    expect(listDiscardedDeliveries()).toEqual([])
    // No retiene el optimista: nunca se va a enviar, así que el pedido se ve como está en el servidor.
    expect(reconcileOptimistic()).toBe(0)
    expect(getOptimistic()).toEqual({})
  })

  it('sin sesión no se envía nada', async () => {
    bindSessionOwner('driver-a')
    await encolaSinSenal('order-a')
    enviadasComo.length = 0

    bindSessionOwner(null)
    post.mockResolvedValue({})
    await flushQueue()

    expect(enviadasComo).toEqual([])
    expect(peekAll()).toHaveLength(1)
  })
})
