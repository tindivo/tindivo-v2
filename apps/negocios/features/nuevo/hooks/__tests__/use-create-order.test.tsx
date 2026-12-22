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

  it('a los 11 minutos de un corte no envía a ciegas: avisa, refresca y espera otro toque', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'))
    post.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({})
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)

    vi.setSystemTime(new Date('2026-12-22T20:11:00Z'))
    await enviar(result)
    expect(post).toHaveBeenCalledTimes(1)
    expect(refetchOrders).toHaveBeenCalledWith({ force: true })
    expect(result.current.error).toContain('quedó sin confirmar')
    expect(result.current.busy).toBe(false)

    await enviar(result)
    expect(post).toHaveBeenCalledTimes(2)
    expect(claveDe(1)).not.toBe(claveDe(0))
  })

  it('el plazo cuenta desde el último envío, no desde el primero', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T20:00:00Z'))
    post.mockRejectedValue(new TypeError('Failed to fetch'))
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-22T20:09:00Z'))
    await enviar(result)
    vi.setSystemTime(new Date('2026-12-22T20:12:00Z'))
    await enviar(result)
    expect(post).toHaveBeenCalledTimes(3)
    expect(claveDe(2)).toBe(claveDe(0))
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
