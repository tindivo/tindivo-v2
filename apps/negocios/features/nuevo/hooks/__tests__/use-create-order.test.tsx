// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { ApiError, ApiTimeoutError } from '@tindivo/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type CreateOrderPayload, useCreateOrder } from '../use-create-order'

const { post, refetchOrders, replace } = vi.hoisted(() => ({
  post: vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>(),
  refetchOrders: vi.fn(async () => {}),
  replace: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { post } }))
vi.mock('@/lib/sound', () => ({ createKitchenSoundTrigger: () => () => {} }))
vi.mock('@/components/dashboard/chrome', () => ({ useDashboard: () => ({ refetchOrders }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))

const pedido: CreateOrderPayload = {
  prep: 20,
  name: 'Vecina',
  phone: '987654001',
  reference: 'Portón verde',
  payment: 'pending_cash',
  amount: '30',
  paysWith: '',
  walletPart: '',
  cashPart: '',
  band: 'near',
  addressDirectoryId: null,
}

const problema = (status: number, code: string, detail: string) =>
  new ApiError({ type: 'about:blank', title: detail, status, code, detail } as never)

const claveDe = (llamada: number) => post.mock.calls[llamada]?.[2]

beforeEach(() => {
  sessionStorage.clear()
  post.mockReset()
  refetchOrders.mockClear()
  replace.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function enviar(hook: { current: ReturnType<typeof useCreateOrder> }, extra = {}) {
  await act(async () => {
    await hook.current.submit({ ...pedido, ...extra }, true)
  })
}

describe('useCreateOrder · un corte no duplica el pedido', () => {
  it('tras un corte de red, el reintento lleva la misma clave', async () => {
    post.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({})
    const { result } = renderHook(() => useCreateOrder())

    await enviar(result)
    await enviar(result)

    expect(claveDe(0)).toMatch(/^[0-9a-f-]{36}$/)
    expect(claveDe(1)).toBe(claveDe(0))
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('un 401 en el reintento no cambia la clave: el primer envío pudo entrar', async () => {
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(problema(401, 'unauthorized', 'Sesión vencida'))
      .mockResolvedValueOnce({})
    const { result } = renderHook(() => useCreateOrder())

    await enviar(result)
    await enviar(result)
    await enviar(result)

    expect(claveDe(2)).toBe(claveDe(0))
  })

  it('un conflicto avisa que el anterior sí entró, refresca el tablero y no envía otro solo', async () => {
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(problema(409, 'idempotency_conflict', 'Idempotency-Key reutilizada'))
      .mockResolvedValue({})
    const { result } = renderHook(() => useCreateOrder())

    await enviar(result)
    await enviar(result, { amount: '45' })

    expect(post).toHaveBeenCalledTimes(2)
    expect(refetchOrders).toHaveBeenCalledWith({ force: true })
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.busy).toBe(false)
    expect(result.current.error).toContain('ya quedó registrado')

    // Si la cajera decide que es otro pedido, lo envía con una clave nueva.
    await enviar(result, { amount: '45' })
    expect(claveDe(2)).not.toBe(claveDe(0))
  })

  it('después de crear uno, el siguiente pedido lleva otra clave', async () => {
    post.mockResolvedValue({})
    const primero = renderHook(() => useCreateOrder())
    await enviar(primero.result)
    primero.unmount()
    const segundo = renderHook(() => useCreateOrder())
    await enviar(segundo.result)
    expect(claveDe(1)).not.toBe(claveDe(0))
  })

  it('pasados los 10 minutos reintenta con la MISMA clave: si el primero no entró, este lo crea', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'))
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: { replayed: false } })
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-22T20:11:00Z'))
    await enviar(result)
    expect(claveDe(1)).toBe(claveDe(0))
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('si el de hace rato sí había entrado, lo dice y no lo da por nuevo; otro toque crea otro', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'))
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: { replayed: true } })
      .mockResolvedValueOnce({ data: { replayed: false } })
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-23T20:00:00Z'))
    await enviar(result)
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.error).toContain('ya quedó registrado')
    await enviar(result)
    expect(claveDe(2)).not.toBe(claveDe(0))
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('mañana, un corte y un reintento rápido tampoco dan por nuevo el pedido de ayer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'))
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: { replayed: true } })
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-23T20:00:00Z'))
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-23T20:01:00Z'))
    await enviar(result)
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.error).toContain('ya quedó registrado')
  })

  it('un reintento enseguida que repite el pedido es el camino normal: va al tablero', async () => {
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ data: { replayed: true } })
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    await enviar(result)
    expect(result.current.error).toBeNull()
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('el aviso sale aunque el tablero no termine nunca de refrescarse', async () => {
    refetchOrders.mockImplementationOnce(() => new Promise<void>(() => {}))
    post
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(problema(409, 'idempotency_conflict', 'Idempotency-Key ya usada'))
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    await enviar(result, { amount: '45' })
    expect(result.current.error).toContain('ya quedó registrado')
    expect(result.current.busy).toBe(false)
  })

  it('sin red, cada intento lleva la misma clave por mucho que pase', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    post.mockRejectedValue(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useCreateOrder())
    for (const hora of ['20:00', '20:11', '20:40']) {
      vi.setSystemTime(new Date(`2026-12-22T${hora}:00Z`))
      await enviar(result)
    }
    expect(post).toHaveBeenCalledTimes(3)
    expect(new Set([claveDe(0), claveDe(1), claveDe(2)]).size).toBe(1)
  })

  it('un rechazo al primer envío no deja nada pendiente: una hora después se envía sin avisos', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'))
    post
      .mockRejectedValueOnce(problema(403, 'forbidden', 'Monto invalido'))
      .mockResolvedValueOnce({})
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-22T21:00:00Z'))
    await enviar(result)
    expect(post).toHaveBeenCalledTimes(2)
    expect(replace).toHaveBeenCalledWith('/')
  })

  it.each([
    ['un corte de red', new TypeError('Failed to fetch')],
    ['el plazo agotado', new ApiTimeoutError('/business/orders', 15_000)],
    ['un 500', problema(500, 'internal_error', 'Ocurrió un error interno')],
  ])('con %s no afirma que el pedido falló', async (_caso, err) => {
    post.mockRejectedValueOnce(err)
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    expect(result.current.error).toContain('No sabemos si el pedido entró')
  })
})
