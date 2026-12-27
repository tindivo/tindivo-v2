// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react'
import { ApiError } from '@tindivo/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-004 y D-005 (R1 de la versión final, lote D), sobre el aviso de entregas que el servidor negó al reconectar.
 *
 * D-004: si fallaba SOLO la escritura del aviso en `localStorage`, la entrega salía de la cola y el aviso no se
 * guardaba en ninguna parte: se perdía en silencio. El aviso se conserva en memoria antes de retirar el intento y
 * sigue a la vista durante la sesión.
 *
 * D-005: el aviso era global del navegador. Quien entraba después en el mismo teléfono veía el número y el detalle
 * de la entrega de la cuenta anterior. Es del motorizado que encoló la entrega y solo él lo ve.
 */

/** El pedido tal como lo devuelve el servidor al preguntarle. */
let pedido: Record<string, unknown> = { status: 'picked_up' }
const post = vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>()
vi.mock('@/lib/api', () => ({
  apiWithToken: () => ({
    post: (...a: [string, unknown, string?]) => post(...a),
    // Tras una negativa se consulta el pedido.
    get: async () => ({ data: { isPreview: false, order: pedido } }),
  }),
}))
// La sesión de Supabase es la que tenga `session-scope` en cada momento (el token es el `user.id`): la cola firma
// con una lectura de sesión cuyo dueño coincide con el del elemento (D-005).
vi.mock('@/lib/supabase/client', async () => {
  const { sessionOwner } = await import('@/lib/session-scope')
  return {
    getSupabaseBrowser: () => ({
      auth: {
        getSession: async () => {
          const id = sessionOwner()
          return { data: { session: id ? { user: { id }, access_token: id } : null } }
        },
      },
    }),
  }
})

const { flushQueue, isNoticed, postTransition } = await import('@/lib/transitions')
const { peekAll } = await import('@/lib/offline-queue')
const { listDiscardedDeliveries, resetDiscardedDeliveriesMemoryForTests } = await import(
  '@/lib/discarded-deliveries'
)
const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { DiscardedDeliveriesNotice } = await import('../discarded-deliveries-notice')

const DISCARDED_PREFIX = 'tindivo.drv.discarded-deliveries.'
const DETALLE_0303 = 'El restaurante ya confirmó el pago por Yape o Plin: entrega sin cobrar'

function rechazoDeGuardia() {
  return new ApiError({
    type: 'about:blank',
    title: 'invalid_state_transition',
    status: 409,
    code: 'invalid_state_transition',
    detail: DETALLE_0303,
  })
}

async function encolarSinSenal(orderId: string, shortId: string) {
  post.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await postTransition(orderId, 'deliver', { paymentReal: 'paid_cash' }, { shortId })
}

async function negadaAlReconectar() {
  post.mockRejectedValueOnce(rechazoDeGuardia())
  await flushQueue()
}

beforeEach(() => {
  localStorage.clear()
  post.mockReset()
  pedido = { status: 'picked_up' }
  bindSessionOwner('driver-a')
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetDiscardedDeliveriesMemoryForTests()
  resetSessionScopeForTests()
})

describe('D-004 · falla solo la escritura del aviso', () => {
  it('con un 409 el aviso aparece, se mantiene durante la sesión y la entrega sale de la cola', async () => {
    await encolarSinSenal('order-1', 'ABCD2345')
    expect(peekAll()).toHaveLength(1)

    const real = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      k: string,
      v: string,
    ) {
      if (k.startsWith(DISCARDED_PREFIX)) throw new DOMException('lleno', 'QuotaExceededError')
      return real.call(this, k, v)
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    render(<DiscardedDeliveriesNotice />)
    await act(() => negadaAlReconectar())

    expect(peekAll()).toHaveLength(0)
    expect(screen.getByRole('alert').textContent).toContain(
      `Tu entrega de #ABCD2345 no se registró: ${DETALLE_0303}`,
    )

    // Otra pantalla de la misma sesión (se vuelve a montar el aviso): sigue ahí.
    cleanup()
    render(<DiscardedDeliveriesNotice />)
    expect(screen.getByRole('alert').textContent).toContain('#ABCD2345')
    expect(listDiscardedDeliveries()).toHaveLength(1)
    // Y dice que no quedó guardado en el teléfono.
    expect(screen.getByText(/se borra si cierras la app/)).toBeTruthy()
    expect(console.error).toHaveBeenCalled()
  })
})

describe('D-005 · el aviso es del motorizado que encoló la entrega', () => {
  it('A → sin sesión → B: B no ve el aviso de A', async () => {
    await encolarSinSenal('order-1', 'ABCD2345')
    await negadaAlReconectar()
    render(<DiscardedDeliveriesNotice />)
    expect(screen.getByRole('alert').textContent).toContain('#ABCD2345')

    act(() => bindSessionOwner(null))
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => bindSessionOwner('driver-b'))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(listDiscardedDeliveries()).toEqual([])
  })

  it('A → nueva sesión de A: A vuelve a ver su aviso', async () => {
    await encolarSinSenal('order-1', 'ABCD2345')
    await negadaAlReconectar()
    render(<DiscardedDeliveriesNotice />)

    act(() => bindSessionOwner(null))
    expect(screen.queryByRole('alert')).toBeNull()
    act(() => bindSessionOwner('driver-a'))
    expect(screen.getByRole('alert').textContent).toContain('#ABCD2345')
  })

  it('una respuesta pendiente de la sesión de A que llega con B dentro no se le muestra a B', async () => {
    await encolarSinSenal('order-1', 'ABCD2345')
    render(<DiscardedDeliveriesNotice />)

    let rechazar!: (e: unknown) => void
    post.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rechazar = rej
        }),
    )
    const enVuelo = flushQueue()
    // La petición ya salió con la sesión de A (la cola lee la sesión antes de enviar).
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-b'))
    await act(async () => {
      rechazar(rechazoDeGuardia())
      await enVuelo
    })

    expect(screen.queryByRole('alert')).toBeNull()
    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-a'))
    // Sigue en la cola a nombre de A: al volver se reenvía y ahí se resuelve.
    post.mockRejectedValueOnce(rechazoDeGuardia())
    await act(async () => flushQueue())
    expect(screen.getByRole('alert').textContent).toContain('#ABCD2345')
  })
})

describe('revisión ajena, segunda pasada, punto 4 · la entrega directa de A que el servidor niega con B dentro', () => {
  /** A envía la entrega (sin cola), entra B y el servidor la rechaza. */
  async function negadaConBDentro(action = 'deliver', error: unknown = rechazoDeGuardia()) {
    let rechazar!: (e: unknown) => void
    post.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rechazar = rej
        }),
    )
    const enVuelo = postTransition(
      'order-1',
      action,
      { paymentReal: 'paid_cash' },
      { shortId: 'ABCD2345' },
    )
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-b'))
    let resultado: unknown
    await act(async () => {
      rechazar(error)
      resultado = await enVuelo
    })
    return resultado
  }

  it('devuelve «stale»; B no ve nada y A, al volver, ve el aviso de D-004', async () => {
    render(<DiscardedDeliveriesNotice />)

    expect(await negadaConBDentro()).toBe('stale')

    expect(screen.queryByRole('alert')).toBeNull()
    expect(listDiscardedDeliveries()).toEqual([])

    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-a'))
    expect(screen.getByRole('alert').textContent).toContain(
      `Tu entrega de #ABCD2345 no se registró: ${DETALLE_0303}`,
    )
    expect(listDiscardedDeliveries()).toEqual([
      expect.objectContaining({ orderId: 'order-1', shortId: 'ABCD2345', ownerId: 'driver-a' }),
    ])
  })

  // CAX-D-004: un fallo pasajero no dice si quedó registrada. No se afirma nada hasta preguntarle al servidor con A.
  it.each([
    ['quedó registrada', { status: 'delivered', paymentReal: 'paid_cash' }, null],
    ['quedó con otro método', { status: 'delivered', paymentReal: 'paid_yape' }, 'otra forma'],
    ['no quedó', { status: 'picked_up' }, DETALLE_0303],
  ])('un 503 con B dentro es incierto: al volver A se comprueba, y %s', async (_caso, order, aviso) => {
    const caido = new ApiError({
      type: 'about:blank',
      title: 'internal_error',
      status: 503,
      code: 'internal_error',
      detail: 'Error interno',
    })
    expect(await negadaConBDentro('deliver', caido)).toBe('stale')
    const clave = post.mock.calls[0]?.[2]
    await act(async () => flushQueue())
    expect(post).toHaveBeenCalledTimes(1)

    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-a'))
    render(<DiscardedDeliveriesNotice />)
    expect(screen.getByRole('alert').textContent).toContain('aún no se confirma')

    pedido = order
    post.mockRejectedValueOnce(rechazoDeGuardia())
    await act(async () => flushQueue())
    expect(post.mock.calls[1]?.[2]).toBe(clave)
    expect(peekAll()).toEqual([])
    if (aviso) expect(screen.getByRole('alert').textContent).toContain(aviso)
    else expect(screen.queryByRole('alert')).toBeNull()
  })

  it('un rechazo de otra acción con B dentro no deja aviso de entrega', async () => {
    expect(await negadaConBDentro('pickup')).toBe('stale')
    act(() => bindSessionOwner(null))
    act(() => bindSessionOwner('driver-a'))
    expect(listDiscardedDeliveries()).toEqual([])
  })

  // Antes solo lo decía la hoja: si ya no estaba, el cobro desaparecía sin aviso (CAX-D-004).
  it('el rechazo sin cambio de sesión queda en el aviso, y a la hoja se le dice que no lo repita', async () => {
    const rechazo = rechazoDeGuardia()
    post.mockRejectedValueOnce(rechazo)
    await expect(
      postTransition('order-1', 'deliver', { paymentReal: 'paid_cash' }, { shortId: 'ABCD2345' }),
    ).rejects.toBe(rechazo)
    expect(isNoticed(rechazo)).toBe(true)
    expect(listDiscardedDeliveries()).toEqual([expect.objectContaining({ detail: DETALLE_0303 })])
  })
})
