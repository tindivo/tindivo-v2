// @vitest-environment jsdom

import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { ApiError, ApiTimeoutError } from '@tindivo/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PaymentChangeAlertHost } from '@/components/dashboard/payment-change-alert'
import { bindSessionOwner } from '@/lib/session-scope'
import { type CreateOrderPayload, useCreateOrder } from '../use-create-order'

const { post, request, refetchOrders, replace, sonar } = vi.hoisted(() => ({
  sonar: vi.fn(),
  post: vi.fn<(path: string, body: unknown, key?: string) => Promise<unknown>>(),
  /** La consulta por un envío anterior: aquí nunca contesta. */
  request: vi.fn(async () => {
    throw new TypeError('Failed to fetch')
  }),
  refetchOrders: vi.fn(async () => {}),
  replace: vi.fn(),
}))
vi.mock('@/lib/api', () => ({ api: { post, request } }))
vi.mock('@/lib/sound', () => ({ createKitchenSoundTrigger: () => sonar }))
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

/** El 409 de `POST /business/orders`: la clave ya creó un pedido con otros datos, o uno cancelado. */
const yaRegistrado = () =>
  problema(
    409,
    'conflict',
    'Tu envío anterior ya quedó registrado. Revísalo en Pedidos antes de seguir. Solo si este es otro pedido, vuelve a tocar el botón.',
  )

const claveDe = (llamada: number) => post.mock.calls[llamada]?.[2]

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  bindSessionOwner('cajera-a')
  post.mockReset()
  refetchOrders.mockClear()
  replace.mockClear()
  sonar.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  bindSessionOwner(null)
})

async function enviar(hook: { current: ReturnType<typeof useCreateOrder> }, extra = {}) {
  await act(async () => {
    await hook.current.submit({ ...pedido, ...extra }, true)
  })
}

/** Pasa el rato que se tarda en leer un aviso: antes, otro toque no cuenta. */
const leerAviso = () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 })
  const ahora = performance.now()
  vi.spyOn(performance, 'now').mockReturnValue(ahora + 2000)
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
      .mockRejectedValueOnce(yaRegistrado())
      .mockResolvedValue({})
    const { result } = renderHook(() => useCreateOrder())

    await enviar(result)
    await enviar(result, { amount: '45' })

    expect(post).toHaveBeenCalledTimes(2)
    expect(refetchOrders).toHaveBeenCalledWith({ force: true })
    expect(replace).not.toHaveBeenCalled()
    expect(result.current.busy).toBe(false)
    expect(result.current.error).toContain('ya quedó registrado')

    // Un toque de más no responde al aviso.
    await enviar(result, { amount: '45' })
    expect(post).toHaveBeenCalledTimes(2)

    // Si la cajera decide que es otro pedido, lo envía con una clave nueva.
    leerAviso()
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
    expect(post).toHaveBeenCalledTimes(2)
    leerAviso()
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
      .mockRejectedValueOnce(yaRegistrado())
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

/**
 * CAX-D-006 y CLI-6: la clave es de una cuenta y de una intención. `abrir` es un formulario nuevo; `cerrarPestana`,
 * además, se lleva `sessionStorage`, que es lo que pasa de verdad.
 */
describe('useCreateOrder · la clave es de su cuenta y de su pedido', () => {
  const corte = () => new TypeError('Failed to fetch')
  const abrir = () => renderHook(() => useCreateOrder())
  const cerrarPestana = (h: { unmount: () => void }) => {
    h.unmount()
    sessionStorage.clear()
  }

  it('A sin confirmar, B crea el suyo, A reintenta: A conserva su clave', async () => {
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const deA = abrir()
    await enviar(deA.result)
    deA.unmount()

    bindSessionOwner('cajera-b')
    const deB = abrir()
    await enviar(deB.result, { name: 'Otra vecina' })
    expect(claveDe(1)).not.toBe(claveDe(0))
    expect(replace).toHaveBeenCalledTimes(1)
    deB.unmount()

    bindSessionOwner('cajera-a')
    await enviar(abrir().result)
    expect(claveDe(2)).toBe(claveDe(0))
  })

  it('cerrar la pestaña tras el corte y volver a escribir el mismo pedido: misma clave', async () => {
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const antes = abrir()
    await enviar(antes.result)
    cerrarPestana(antes)
    await enviar(abrir().result)
    expect(claveDe(1)).toBe(claveDe(0))
  })

  it('cerrar la pestaña CON el envío en vuelo: el mismo pedido lleva la misma clave', async () => {
    post.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue({})
    const antes = abrir()
    act(() => void antes.result.current.submit(pedido, true))
    cerrarPestana(antes)
    await enviar(abrir().result)
    expect(claveDe(1)).toBe(claveDe(0))
  })

  it('otro pedido con uno sin confirmar: no lo envía, lo avisa; al segundo toque va con OTRA clave y no gasta la primera', async () => {
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const antes = abrir()
    await enviar(antes.result)
    cerrarPestana(antes)

    const otro = abrir()
    await enviar(otro.result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(1)
    expect(otro.result.current.error).toContain('no sabemos si entró')
    expect(otro.result.current.busy).toBe(false)
    expect(refetchOrders).toHaveBeenCalledWith({ force: true })

    // Un doble toque no cuenta como respuesta al aviso.
    await enviar(otro.result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(1)

    leerAviso()
    await enviar(otro.result, { name: 'Otro vecino' })
    expect(claveDe(1)).not.toBe(claveDe(0))
    otro.unmount()

    await enviar(abrir().result)
    expect(claveDe(2)).toBe(claveDe(0))
  })

  it('dos pestañas a la vez con pedidos distintos: cada una su clave, sin avisos, y una no borra la de la otra', async () => {
    let fallarPrimera: (e: Error) => void = () => {}
    post
      .mockImplementationOnce(
        () =>
          new Promise((_r, rechazar) => {
            fallarPrimera = rechazar
          }),
      )
      .mockResolvedValue({})
    const una = abrir()
    // Cada pestaña tiene su memoria: con el mismo módulo, la segunda sabría lo que solo sabe la primera.
    vi.resetModules()
    const suSesion = await import('@/lib/session-scope')
    suSesion.bindSessionOwner('cajera-a')
    const suPanel = await import('../use-create-order')
    const otra = renderHook(() => suPanel.useCreateOrder())
    let envio: Promise<void> = Promise.resolve()
    act(() => {
      envio = una.result.current.submit(pedido, true)
    })
    await enviar(otra.result, { name: 'Otro vecino' })
    expect(claveDe(1)).not.toBe(claveDe(0))
    expect(replace).toHaveBeenCalledTimes(1)

    await act(async () => {
      fallarPrimera(corte())
      await envio
    })
    cerrarPestana(una)
    await enviar(abrir().result)
    expect(claveDe(2)).toBe(claveDe(0))
  })

  it('corregir los datos en el mismo formulario es la misma intención: misma clave', async () => {
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const { result } = abrir()
    await enviar(result)
    await enviar(result, { amount: '45' })
    expect(claveDe(1)).toBe(claveDe(0))
  })

  it('un 401 al PRIMER envío tampoco suelta la clave, y al volver a entrar no pregunta por él', async () => {
    post
      .mockRejectedValueOnce(problema(401, 'unauthorized', 'Sesión vencida'))
      .mockResolvedValue({})
    const antes = abrir()
    await enviar(antes.result)
    antes.unmount()
    const otro = abrir()
    await enviar(otro.result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(2)
    otro.unmount()
    await enviar(abrir().result)
    expect(claveDe(2)).toBe(claveDe(0))
  })

  it.each([
    ['la API nueva', yaRegistrado()],
    ['la API anterior', problema(409, 'idempotency_conflict', 'Idempotency-Key ya usada')],
  ])('el 409 de %s: avisa y NUNCA reenvía solo', async (_api, conflicto) => {
    post.mockRejectedValueOnce(corte()).mockRejectedValueOnce(conflicto).mockResolvedValue({})
    const { result } = abrir()
    await enviar(result)
    await enviar(result, { amount: '45' })
    expect(post).toHaveBeenCalledTimes(2)
    expect(result.current.error).toContain('ya quedó registrado')
    leerAviso()
    await enviar(result, { amount: '45' })
    expect(claveDe(2)).not.toBe(claveDe(0))
  })

  it('en disco no queda ningún dato del cliente ni del pedido', async () => {
    post.mockRejectedValue(corte())
    await enviar(abrir().result)
    expect(localStorage).toHaveLength(1)
    const guardado = JSON.stringify(Object.entries(localStorage))
    for (const dato of ['Vecina', '987654001', 'Portón', 'pending']) {
      expect(guardado).not.toContain(dato)
    }
  })

  it('pasados 7 días según el reloj del equipo no se borra: se dice una vez y conserva su clave (CAX-DE-003)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z'))
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const antes = abrir()
    await enviar(antes.result)
    antes.unmount()
    vi.setSystemTime(new Date('2026-12-09T20:00:00Z'))
    const { result } = abrir()
    await enviar(result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(1)
    expect(result.current.error).toContain('no sabemos si entró')
    leerAviso()
    await enviar(result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(2)
    expect(Object.keys(localStorage)).toEqual([expect.stringContaining(claveDe(0) ?? '-')])
  })

  it('sin almacenamiento se puede pedir igual, y el reintento del formulario lleva la misma clave', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError')
    })
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const { result } = abrir()
    await enviar(result)
    await enviar(result)
    expect(claveDe(1)).toBe(claveDe(0))
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('si el almacenamiento rechaza toda escritura, pregunta una vez y al segundo toque deja crear', async () => {
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const antes = abrir()
    await enviar(antes.result)
    antes.unmount()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError')
    })
    const otro = abrir()
    await enviar(otro.result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(1)
    leerAviso()
    await enviar(otro.result, { name: 'Otro vecino' })
    expect(post).toHaveBeenCalledTimes(2)
    expect(claveDe(1)).not.toBe(claveDe(0))
  })

  it('la huella no depende del celular: no se puede sacar probando números', async () => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
    post.mockRejectedValue(corte())
    const guardado: string[] = []
    for (const phone of ['987654001', '912345678']) {
      localStorage.clear()
      const h = abrir()
      // La memoria de la pestaña pasa de una prueba a otra, y las de «sin almacenamiento» dejan ahí un pendiente: con
      // su celular y su referencia sería el mismo cliente, y habría aviso. Aquí solo se mira la huella.
      await enviar(h.result, { phone, name: 'Sin huella', reference: 'Casa sin huella' })
      // `turn` es el orden de los envíos de la pestaña: sube en cada vuelta.
      guardado.push(JSON.stringify(Object.entries(localStorage)).replace(/,\\"turn\\":\d+/, ''))
      h.unmount()
    }
    expect(guardado[0]).toContain('sums')
    expect(guardado[1]).toBe(guardado[0])
  })

  it('dice siempre qué aviso vio: null al principio; tras el 409, la clave que lo recibió y su pedido (CAX-A-006)', async () => {
    const aviso = new ApiError({
      type: 'about:blank',
      title: 'Ya hay',
      status: 409,
      code: 'conflict',
      detail: 'Ya hay un pedido reciente de este cliente (#ABCD2345).',
      previousShortId: 'ABCD2345',
    } as never)
    post.mockRejectedValueOnce(aviso).mockResolvedValue({})
    const { result, unmount } = renderHook(() => useCreateOrder())
    await enviar(result)
    leerAviso()
    await enviar(result)
    unmount()
    await enviar(renderHook(() => useCreateOrder()).result)

    const vistos = post.mock.calls.map((c) => (c[1] as { previousNotice?: unknown }).previousNotice)
    expect(vistos).toEqual([null, { key: claveDe(0), shortId: 'ABCD2345' }, null])
    expect(claveDe(1)).not.toBe(claveDe(0))
  })

  it('el 409 puede ser un pedido de la API anterior: se enseña el texto del servidor y el otro toque sale con otra clave (CAX-B-006)', async () => {
    const texto =
      'Ya hay un pedido reciente de este cliente (#ABCD2345). Revísalo en Pedidos antes de seguir. Solo si este es otro pedido, vuelve a tocar el botón.'
    post
      .mockRejectedValueOnce(corte())
      .mockRejectedValueOnce(problema(409, 'conflict', texto))
      .mockResolvedValue({})
    const { result } = renderHook(() => useCreateOrder())
    await enviar(result)
    await enviar(result)

    expect(post).toHaveBeenCalledTimes(2)
    expect(result.current.error).toBe(texto)
    leerAviso()
    await enviar(result)
    expect(claveDe(1)).toBe(claveDe(0))
    expect(claveDe(2)).not.toBe(claveDe(0))
  })

  it('dos pedidos que solo difieren en el celular: avisa y sale con otra clave', async () => {
    post.mockRejectedValueOnce(corte()).mockResolvedValue({})
    const antes = abrir()
    await enviar(antes.result)
    antes.unmount()
    const otro = abrir()
    await enviar(otro.result, { phone: '987654002' })
    expect(post).toHaveBeenCalledTimes(1)
    expect(otro.result.current.error).toContain('no sabemos si entró')
    leerAviso()
    await enviar(otro.result, { phone: '987654002' })
    expect(claveDe(1)).not.toBe(claveDe(0))
    expect(replace).toHaveBeenCalledWith('/')
  })

  it.each([
    ['a la primera', false],
    ['tras otro corte en el formulario nuevo', true],
  ])('corte → formulario nuevo con lo mismo → ya registrado (%s): un toque de más no crea otro, y el aviso queda en el tablero', async (_c, otroCorte) => {
    // El host vive en el armazón del panel, que no se desmonta al navegar.
    render(<PaymentChangeAlertHost />)
    post.mockRejectedValueOnce(corte())
    if (otroCorte) post.mockRejectedValueOnce(corte())
    post
      .mockResolvedValueOnce({ data: { replayed: true } })
      .mockResolvedValue({ data: { replayed: false } })
    const antes = abrir()
    await enviar(antes.result)
    antes.unmount()

    const nuevo = abrir()
    if (otroCorte) await enviar(nuevo.result)
    await enviar(nuevo.result)
    const envios = post.mock.calls.length
    await enviar(nuevo.result)
    leerAviso()
    await enviar(nuevo.result)
    expect(post).toHaveBeenCalledTimes(envios)
    expect(new Set(post.mock.calls.map((c) => c[2])).size).toBe(1)

    expect(sonar).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledExactlyOnceWith('/')
    nuevo.unmount()
    expect(
      screen.getByText(
        'Este pedido ya estaba registrado: no se creó otro. Si el cliente pidió dos iguales, crea el segundo desde Nuevo pedido.',
      ),
    ).toBeTruthy()

    // El segundo pedido igual, desde otro formulario, sí se crea.
    await enviar(abrir().result)
    expect(post).toHaveBeenCalledTimes(envios + 1)
    expect(post.mock.lastCall?.[2]).not.toBe(claveDe(0))
    expect(sonar).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledTimes(2)
  })

  it('corte → días después, formulario nuevo con lo mismo: no navega, dice que es de antes y el siguiente toque lo crea', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T20:00:00Z') })
    post
      .mockRejectedValueOnce(corte())
      .mockResolvedValueOnce({ data: { replayed: true } })
      .mockResolvedValue({ data: { replayed: false } })
    const antes = abrir()
    await enviar(antes.result)
    cerrarPestana(antes)

    vi.setSystemTime(new Date('2026-12-24T20:00:00Z'))
    const nuevo = abrir()
    await enviar(nuevo.result)
    expect(claveDe(1)).toBe(claveDe(0))
    expect(replace).not.toHaveBeenCalled()
    expect(sonar).not.toHaveBeenCalled()
    expect(nuevo.result.current.error).toContain('ya quedó registrado antes')
    expect(nuevo.result.current.error).toContain('Si este es otro pedido, vuelve a tocar el botón')

    await enviar(nuevo.result)
    expect(post).toHaveBeenCalledTimes(2)
    leerAviso()
    await enviar(nuevo.result)
    expect(claveDe(2)).not.toBe(claveDe(0))
    expect(replace).toHaveBeenCalledExactlyOnceWith('/')
  })

  it('«ya estaba registrado» de A con B ya dentro: ni aviso ni navegación en la pantalla de B', async () => {
    render(<PaymentChangeAlertHost />)
    post.mockRejectedValueOnce(corte()).mockResolvedValue({ data: { replayed: true } })
    const antes = abrir()
    await enviar(antes.result)
    antes.unmount()
    // B entra mientras se refresca el tablero.
    refetchOrders.mockImplementationOnce(async () => bindSessionOwner('cajera-b'))
    await enviar(abrir().result)
    expect(screen.queryByRole('status')).toBeNull()
    expect(replace).not.toHaveBeenCalled()
  })
})
