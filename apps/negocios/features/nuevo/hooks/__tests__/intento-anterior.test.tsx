// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-R2-1 y D-R2-2, contra un servidor que decide como la `0311`: la clave es de una cuenta; con el mismo cuerpo repite la
 * respuesta, con otro responde 409, y si no la conoce crea el pedido.
 *
 * La API de aquí es la anterior: no conoce la consulta por una clave (404), y la clave es lo único que protege. Con la
 * consulta: `una-intencion-un-pedido.test.tsx`.
 *
 * `recargar` deja vacía la memoria del panel (módulos nuevos) y conserva la pestaña: es lo que pasa al publicar una
 * versión. `otraPestana`, además, empieza sin `sessionStorage`.
 */

const { post, request, cuenta, avisos } = vi.hoisted(() => ({
  request: vi.fn<(path: string) => Promise<unknown>>(),
  avisos: [] as string[],
  post: vi.fn<(path: string, body: unknown, key: string) => Promise<unknown>>(),
  cuenta: { id: 'cajera-a' },
}))
vi.mock('@/lib/api', () => ({ api: { post, request } }))
vi.mock('@/lib/sound', () => ({ createKitchenSoundTrigger: () => () => {} }))
vi.mock('@/lib/payment-change-bus', () => ({
  notifyPaymentChanged: (texto: string) => {
    avisos.push(texto)
  },
}))
vi.mock('@/lib/session-scope', () => ({
  sessionOwner: () => cuenta.id,
  StaleSessionError: class extends Error {},
}))
vi.mock('@/components/dashboard/chrome', () => ({
  useDashboard: () => ({ refetchOrders: async () => {} }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => {} }) }))

const pedido = {
  prep: 20,
  name: 'Vecina',
  phone: '987654001',
  reference: 'Portón verde',
  payment: 'pending_cash' as const,
  amount: '30',
  paysWith: '',
  walletPart: '',
  cashPart: '',
  band: 'near' as const,
  addressDirectoryId: null,
}
const cuerpoDe = (p: typeof pedido) => ({
  deliveryMethod: 'delivery',
  paymentIntent: 'pending_cash',
  customerName: p.name,
  customerPhone: p.phone,
  deliveryReference: p.reference,
  deliveryDistanceBand: p.band,
  prepTimeMinutes: p.prep,
  totalAmount: Number(p.amount),
})

/** `cuenta:clave` → cuerpo, como `creation_idempotency`. */
const claves = new Map<string, string>()
let creados: { cuenta: string; celular: string; nombre: string }[] = []
/** La próxima petición no llega al servidor, o llega y se pierde su respuesta. */
let corte: 'ida' | 'vuelta' | null = null

type Aviso = { key: string; shortId: string } | null
/**
 * Clientes con un pedido que creó la API anterior, sin clave (CAX-B-006): el 409 trae `previousShortId`, y solo crea el
 * envío que confirma ESE aviso (CAX-A-006). Aviso sin gastar → el contenido que lo recibió.
 */
let sinClave: string[] = []
const avisados = new Map<string, string>()

function servidor(
  quien: string,
  { previousNotice, ...cuerpo }: ReturnType<typeof cuerpoDe> & { previousNotice?: Aviso },
  clave: string,
) {
  const id = `${quien}:${clave}`
  const texto = JSON.stringify(cuerpo)
  const antes = claves.get(id)
  const confirma =
    previousNotice?.shortId === 'ABCD2345' &&
    avisados.get(`${quien}:${previousNotice.key}`) === texto
  if (confirma) avisados.delete(`${quien}:${previousNotice.key}`)
  const repite = antes === 'aviso' && avisados.get(id) === texto
  if (repite || (antes === undefined && sinClave.includes(cuerpo.customerName) && !confirma)) {
    avisados.set(id, texto)
    claves.set(id, 'aviso')
    const detail = 'Ya hay un pedido reciente de este cliente (#ABCD2345).'
    const extra = { previousShortId: 'ABCD2345' }
    throw new ApiError({ title: detail, status: 409, code: 'conflict', detail, ...extra } as never)
  }
  if (antes === texto) return { data: { replayed: true } }
  if (antes !== undefined) {
    const detail = 'Tu envío anterior ya quedó registrado. Revísalo en Pedidos antes de seguir.'
    throw new ApiError({ title: detail, status: 409, code: 'conflict', detail } as never)
  }
  claves.set(id, texto)
  creados.push({ cuenta: quien, celular: cuerpo.customerPhone, nombre: cuerpo.customerName })
  return { data: { replayed: false } }
}

let useCreateOrder: typeof import('../use-create-order')['useCreateOrder']
let ApiError: typeof import('@tindivo/api-client')['ApiError']
let ApiHttpError: typeof import('@tindivo/api-client')['ApiHttpError']
async function recargar() {
  cleanup()
  vi.resetModules()
  ;({ ApiError, ApiHttpError } = await import('@tindivo/api-client'))
  useCreateOrder = (await import('../use-create-order')).useCreateOrder
}
async function otraPestana() {
  sessionStorage.clear()
  await recargar()
}
const abrir = () => renderHook(() => useCreateOrder()).result
async function enviar(form: ReturnType<typeof abrir>, extra: Partial<typeof pedido> = {}) {
  await act(async () => {
    await form.current.submit({ ...pedido, ...extra }, true)
  })
  return form.current.error
}
/** El rato que se tarda en leer un aviso: antes, otro toque no cuenta. */
const leer = () => {
  vi.setSystemTime(Date.now() + 2_000)
  const ahora = performance.now()
  vi.spyOn(performance, 'now').mockReturnValue(ahora + 2_000)
}
/** Otro formulario que coincide con un envío pendiente, quizá de otro celular: pregunta sin enviar, y el otro toque sale. */
async function pasarAviso(form: ReturnType<typeof abrir>, extra: Partial<typeof pedido> = {}) {
  const antes = post.mock.calls.length
  expect(await enviar(form, extra)).toContain('no sabemos si entró')
  expect(post).toHaveBeenCalledTimes(antes)
  leer()
  return enviar(form, extra)
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  localStorage.clear()
  sessionStorage.clear()
  claves.clear()
  creados = []
  sinClave = []
  avisados.clear()
  avisos.length = 0
  corte = null
  cuenta.id = 'cajera-a'
  post.mockReset().mockImplementation(async (_path, cuerpo, clave) => {
    const este = corte
    corte = null
    if (este === 'ida') throw new TypeError('Failed to fetch')
    const res = servidor(cuenta.id, JSON.parse(JSON.stringify(cuerpo)), clave)
    if (este === 'vuelta') throw new TypeError('Failed to fetch')
    return res
  })
  request.mockReset().mockImplementation(async (path) => {
    throw new ApiHttpError(path, 404)
  })
  await recargar()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('el envío sin confirmar lo dejó la versión anterior del panel (D-R2-1)', () => {
  const VIEJA = '11111111-1111-4111-8111-111111111111'
  /** Los dos formatos anteriores, tal como quedaban en `sessionStorage`. */
  const formatos: [string, () => void][] = [
    ['el de producción', () => sessionStorage.setItem('tindivo:new-order-key', VIEJA)],
    [
      'el de las ramas de prueba',
      () => sessionStorage.setItem('tindivo:new-order-attempt', `${VIEJA}|${Date.now()}`),
    ],
  ]

  it.each(
    formatos,
  )('%s: el pedido había entrado; tras actualizar, el reintento no crea otro', async (_f, guardar) => {
    guardar()
    servidor('cajera-a', cuerpoDe(pedido), VIEJA)
    await recargar()
    const error = await pasarAviso(abrir())
    expect(post.mock.lastCall?.[2]).toBe(VIEJA)
    expect(creados).toHaveLength(1)
    // El de producción no guardaba la hora: cuenta como de hace rato, y puede ser otro igual. Se dice, no se da por creado.
    if (_f === 'el de producción') expect(error).toContain('Un pedido igual ya quedó registrado')
    else expect(error).toBeNull()
  })

  it('había entrado y el de ahora es otro: lo avisa sin crearlo, y el siguiente toque sí lo crea', async () => {
    formatos[0]?.[1]()
    servidor('cajera-a', cuerpoDe(pedido), VIEJA)
    await recargar()
    const form = abrir()
    expect(await pasarAviso(form, { name: 'Otro vecino' })).toContain('ya quedó registrado')
    expect(creados).toHaveLength(1)
    leer()
    expect(await enviar(form, { name: 'Otro vecino' })).toBeNull()
    expect(creados.map((c) => c.nombre)).toEqual(['Vecina', 'Otro vecino'])
  })

  it('no había entrado: se crea con esa clave, y no se vuelve a usar aunque se recargue', async () => {
    formatos[0]?.[1]()
    await recargar()
    await pasarAviso(abrir())
    expect(creados).toHaveLength(1)
    await recargar()
    const form = abrir()
    // No se sabe si lo que quedó sin confirmar era ese mismo pedido: se dice una vez.
    expect(await enviar(form, { name: 'Otro vecino' })).toContain('no sabemos si entró')
    leer()
    expect(await enviar(form, { name: 'Otro vecino' })).toBeNull()
    expect(post.mock.lastCall?.[2]).not.toBe(VIEJA)
    expect(creados).toHaveLength(2)
  })

  it('otro corte con esa clave y se cierra la pestaña: la nueva la sigue llevando', async () => {
    formatos[0]?.[1]()
    servidor('cajera-a', cuerpoDe(pedido), VIEJA)
    await recargar()
    const form = abrir()
    expect(await enviar(form)).toContain('no sabemos si entró')
    leer()
    corte = 'vuelta'
    await enviar(form)
    await otraPestana()
    await pasarAviso(abrir())
    expect(post.mock.lastCall?.[2]).toBe(VIEJA)
    expect(creados).toHaveLength(1)
  })

  it('entró, se perdió la respuesta y se reintenta en el mismo formulario: va al tablero, sin botón que lo duplique', async () => {
    formatos[0]?.[1]()
    await recargar()
    const form = abrir()
    expect(await enviar(form)).toContain('no sabemos si entró')
    leer()
    corte = 'vuelta'
    await enviar(form)
    expect(await enviar(form)).toBeNull()
    expect(avisos).toHaveLength(1)
    expect(creados).toHaveLength(1)
    // Con esa clave pudo viajar otro pedido desde la versión anterior, y nadie lo había dicho.
    expect(await enviar(abrir(), { name: 'Otro vecino' })).toContain('no sabemos si entró')
  })

  it('se pregunta por ella a cada cuenta y a cada cliente, y no por corregir un dato', async () => {
    formatos[0]?.[1]()
    await recargar()
    expect(await enviar(abrir())).toContain('no sabemos si entró')
    cuenta.id = 'cajera-b'
    expect(await enviar(abrir())).toContain('no sabemos si entró')
    const form = abrir()
    expect(await enviar(form, { name: 'Don Pepe', phone: '911111111' })).toContain(
      'no sabemos si entró',
    )
    expect(post).not.toHaveBeenCalled()
    leer()
    expect(await enviar(form, { name: 'Don Pepe', phone: '911111111', amount: '31' })).toBeNull()
    expect(post.mock.lastCall?.[2]).toBe(VIEJA)
  })

  it('en esa pestaña entra antes otra cajera: su pedido se crea, y a la primera no se le pierde la clave', async () => {
    formatos[0]?.[1]()
    servidor('cajera-a', cuerpoDe(pedido), VIEJA)
    await recargar()
    cuenta.id = 'cajera-b'
    expect(await pasarAviso(abrir(), { name: 'De B' })).toBeNull()
    cuenta.id = 'cajera-a'
    await pasarAviso(abrir())
    expect(creados.map((c) => c.cuenta)).toEqual(['cajera-a', 'cajera-b'])
  })
})

describe('dos pedidos que solo difieren en el celular (D-R2-2)', () => {
  const OTRO = { phone: '987654002' }

  it('en la misma pestaña consta el celular: avisa, y cada uno sale con su clave', async () => {
    corte = 'ida'
    await enviar(abrir())
    expect(await pasarAviso(abrir(), OTRO)).toBeNull()
    expect(await enviar(abrir())).toBeNull()
    expect(post.mock.calls[1]?.[2]).not.toBe(post.mock.calls[0]?.[2])
    expect(post.mock.calls[2]?.[2]).toBe(post.mock.calls[0]?.[2])
    expect(creados.map((c) => c.celular)).toEqual(['987654002', '987654001'])
    expect(localStorage).toHaveLength(0)
  })

  it('en otra pestaña: el primero nunca entró y el segundo se crea; el recordatorio del primero sigue', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    expect(await pasarAviso(abrir(), OTRO)).toBeNull()
    expect(creados.map((c) => c.celular)).toEqual(['987654002'])

    // El primero se vuelve a escribir, o va otro distinto: el panel lo dice antes de enviar, una sola vez.
    const form = abrir()
    expect(await enviar(form)).toContain('no sabemos si entró')
    expect(creados).toHaveLength(1)
    leer()
    expect(await enviar(form)).toBeNull()
    expect(creados.map((c) => c.celular)).toEqual(['987654002', '987654001'])
    cleanup()
    expect(await enviar(abrir(), { name: 'Otro vecino' })).toBeNull()
  })

  it('con otro corte en medio del segundo, tampoco se pierde', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain('no sabemos si entró')
    leer()
    corte = 'ida'
    await enviar(form, OTRO)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(await enviar(abrir(), { name: 'Otro vecino' })).toContain('no sabemos si entró')
  })

  it.each([
    ['el mismo formulario', 'mismo', 0],
    ['otro formulario', 'otro', 0],
    ['otra pestaña', 'pestana', 0],
    ['otro formulario, pasados 10 minutos', 'otro', 11 * 60_000],
  ])('el primero nunca entró; el segundo sí, con la respuesta perdida, y se reintenta en %s: el recordatorio sigue', async (_c, donde, espera) => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain('no sabemos si entró')
    leer()
    corte = 'vuelta'
    await enviar(form, OTRO)
    vi.setSystemTime(Date.now() + espera)
    if (donde === 'pestana') await otraPestana()
    const reintento = donde === 'mismo' ? form : abrir()
    const error = await (donde === 'pestana' ? pasarAviso : enviar)(reintento, OTRO)
    expect(error ?? '').toContain(espera ? 'Un pedido igual ya quedó registrado' : '')
    if (espera) {
      // Era otro igual, y ya se le pidió mirar Pedidos: se crea sin preguntar de nuevo.
      leer()
      expect(await enviar(reintento, OTRO)).toBeNull()
    }
    expect(creados).toHaveLength(espera ? 2 : 1)
    expect(await enviar(abrir(), { name: 'Un tercero' })).toContain('no sabemos si entró')
  })

  it('el primero nunca entró; el segundo sí, con la respuesta perdida, y se corrige: el 409 no borra el recordatorio del primero', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain('no sabemos si entró')
    leer()
    corte = 'vuelta'
    await enviar(form, OTRO)
    const corregido = { ...OTRO, amount: '35' }
    expect(await enviar(form, corregido)).toContain('ya quedó registrado')
    expect(creados.map((c) => c.celular)).toEqual(['987654002'])
    // Ya se le pidió mirar Pedidos: con los mismos datos no se pregunta otra vez.
    leer()
    expect(await enviar(form, corregido)).toBeNull()
    expect(await enviar(abrir(), { name: 'Un tercero' })).toContain('no sabemos si entró')
  })

  it('el segundo se cortó y se vuelve al primero, que se crea: el recordatorio del segundo sigue', async () => {
    corte = 'ida'
    await enviar(abrir())
    const segundo = abrir()
    expect(await enviar(segundo, OTRO)).toContain('no sabemos si entró')
    leer()
    corte = 'ida'
    await enviar(segundo, OTRO)
    expect(await enviar(abrir())).toBeNull()
    expect(creados.map((c) => c.celular)).toEqual(['987654001'])
    expect(await enviar(abrir(), { name: 'Un tercero' })).toContain('no sabemos si entró')
  })

  it('un solo pedido, reintentado desde otra pestaña cuando ya había entrado: pregunta una vez, no crea otro y no quedan avisos', async () => {
    corte = 'vuelta'
    await enviar(abrir())
    await otraPestana()
    // La pestaña nueva no sabe qué celular llevaba aquel: pregunta, y sale con su clave.
    expect(await pasarAviso(abrir())).toBeNull()
    expect(post.mock.calls[1]?.[2]).toBe(post.mock.calls[0]?.[2])
    expect(creados).toHaveLength(1)
    expect(await enviar(abrir(), { name: 'Un tercero' })).toBeNull()
  })

  it('el segundo recibe el 409 de un pedido sin clave: se avisa una vez, se crea al tocar otra, y el primero sigue pendiente', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    sinClave = ['Vecina']
    const form = abrir()
    // El texto lo pone el panel o, desde CAX-B-006, el servidor.
    expect(await pasarAviso(form, OTRO)).toMatch(/ya quedó registrado|Ya hay un pedido reciente/)
    leer()
    expect(await enviar(form, OTRO)).toBeNull()
    expect(creados.map((c) => c.celular)).toEqual(['987654002'])
    expect(await enviar(abrir(), { name: 'Un tercero' })).toContain('no sabemos si entró')
  })

  it('el mismo 409, y en ese formulario se escribe otro pedido: ese sí pregunta', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    sinClave = ['Vecina']
    const form = abrir()
    await pasarAviso(form, OTRO)
    leer()
    expect(await enviar(form, { name: 'Un tercero', phone: '911111111' })).toContain(
      'no sabemos si entró',
    )
    expect(creados).toEqual([])
  })

  it('el mismo 409, y la cajera se va sin tocar otra vez: el primero sigue pendiente', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    sinClave = ['Vecina']
    await pasarAviso(abrir(), OTRO)
    await otraPestana()
    expect(await enviar(abrir(), { name: 'Un tercero' })).toContain('no sabemos si entró')
  })

  it('el mismo 409 sin otro pedido de por medio: sin avisos después (control)', async () => {
    sinClave = ['Vecina']
    const form = abrir()
    await enviar(form)
    leer()
    expect(await enviar(form)).toBeNull()
    expect(await enviar(abrir(), { name: 'Un tercero' })).toBeNull()
  })

  it('el aviso de un pedido sin clave vale para el formulario que lo recibió: otro igual recibe el suyo (CAX-A-006)', async () => {
    sinClave = ['Vecina']
    const una = abrir()
    const otra = abrir()
    expect(await enviar(una)).toContain('Ya hay un pedido reciente')
    expect(await enviar(otra)).toContain('Ya hay un pedido reciente')
    expect(creados).toEqual([])
    leer()
    expect(await enviar(una)).toBeNull()
    expect(await enviar(otra)).toBeNull()
    expect(creados).toHaveLength(2)
  })

  it('se pierde la respuesta de ese aviso: el reintento lo recibe y el toque siguiente crea (CAX-A-006)', async () => {
    sinClave = ['Vecina']
    const form = abrir()
    // El servidor respondió 409 y no llegó: para el panel es un corte.
    post.mockImplementationOnce(async (_path, cuerpo, clave) => {
      expect(() => servidor(cuenta.id, JSON.parse(JSON.stringify(cuerpo)), clave)).toThrow()
      throw new TypeError('Failed to fetch')
    })
    expect(await enviar(form)).toContain('No sabemos si el pedido entró')
    expect(await enviar(form)).toContain('Ya hay un pedido reciente')
    expect(post.mock.calls[1]?.[2]).toBe(post.mock.calls[0]?.[2])
    leer()
    expect(await enviar(form)).toBeNull()
    expect(creados).toHaveLength(1)
  })

  it('el primero sí había entrado: el servidor lo dice y no se crea nada con su clave', async () => {
    corte = 'vuelta'
    await enviar(abrir())
    await otraPestana()
    const form = abrir()
    expect(await pasarAviso(form, OTRO)).toContain('ya quedó registrado')
    expect(creados.map((c) => c.celular)).toEqual(['987654001'])
    // Ese 409, sin `previousShortId`, sí dice qué pasó con el primero: no queda nada pendiente.
    leer()
    expect(await enviar(form, OTRO)).toBeNull()
    expect(await enviar(abrir(), { name: 'Un tercero' })).toBeNull()
  })

  it('el aviso vale para esos datos: con otro celular se vuelve a preguntar (CAX-D-006)', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain('no sabemos si entró')
    leer()
    expect(await pasarAviso(form, { phone: '987654003' })).toBeNull()
    expect(creados.map((c) => c.celular)).toEqual(['987654003'])
  })

  it('va a Pedidos, no está, y lo escribe de nuevo: ya respondió, y se crea con la clave de aquel', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    expect(await enviar(abrir())).toContain('no sabemos si entró')
    cleanup()
    leer()
    expect(await enviar(abrir())).toBeNull()
    expect(post.mock.calls[1]?.[2]).toBe(post.mock.calls[0]?.[2])
    expect(creados).toHaveLength(1)
  })

  it.each([
    ['el mismo formulario, un rato después', false, 30 * 60_000],
    ['otro formulario, enseguida', true, 0],
  ])('mientras se lee el aviso, la otra pestaña lo registra y suelta la clave: desde %s no se crea otro', async (_c, otroForm, espera) => {
    corte = 'ida'
    await enviar(abrir())
    const clave = post.mock.calls[0]?.[2] ?? ''
    await otraPestana()
    const form = abrir()
    expect(await enviar(form)).toContain('no sabemos si entró')
    // La otra pestaña reintentó: entró, y su clave ya no está pendiente.
    servidor('cajera-a', cuerpoDe(pedido), clave)
    localStorage.clear()
    leer()
    vi.setSystemTime(Date.now() + espera)
    const error = await enviar(otroForm ? abrir() : form)
    expect(post.mock.lastCall?.[2]).toBe(clave)
    expect(creados).toHaveLength(1)
    // Enseguida, al tablero con su aviso; pasado un rato se dice en el formulario.
    if (espera) expect(error).toContain('Un pedido igual ya quedó registrado')
    else expect(avisos).toHaveLength(1)
    // Era un segundo pedido igual: se crea desde Nuevo pedido, como dice ese aviso.
    expect(await enviar(abrir())).toBeNull()
    expect(creados).toHaveLength(2)
  })

  it('entre el aviso y el toque entra otra cajera: la clave de la primera no viaja con ella', async () => {
    corte = 'ida'
    await enviar(abrir())
    await otraPestana()
    const form = abrir()
    expect(await enviar(form)).toContain('no sabemos si entró')
    leer()
    cuenta.id = 'cajera-b'
    expect(await enviar(form)).toBeNull()
    expect(post.mock.lastCall?.[2]).not.toBe(post.mock.calls[0]?.[2])
  })

  it('el mismo pedido, celular incluido, desde otro formulario de la pestaña: se crea sin dejar avisos (control)', async () => {
    corte = 'ida'
    await enviar(abrir())
    expect(await enviar(abrir())).toBeNull()
    expect(creados).toHaveLength(1)
    expect(localStorage).toHaveLength(0)
    expect(await enviar(abrir(), { name: 'Otro vecino' })).toBeNull()
  })

  it.each([
    ['nunca entró', 'ida' as const],
    ['había entrado', 'vuelta' as const],
  ])('en el MISMO formulario se borra todo y se escribe el de otro cliente, y el primero %s: avisa antes y sale con otra clave (CAX-D-006)', async (_c, primero) => {
    corte = primero
    const form = abrir()
    await enviar(form)
    expect(await pasarAviso(form, { ...OTRO, name: 'Otro vecino' })).toBeNull()
    expect(post.mock.calls[1]?.[2]).not.toBe(post.mock.calls[0]?.[2])
    expect(creados.at(-1)?.nombre).toBe('Otro vecino')
    // El primero conserva su clave: volver a escribirlo no lo duplica.
    await enviar(abrir())
    expect(post.mock.lastCall?.[2]).toBe(post.mock.calls[0]?.[2])
    expect(creados.filter((c) => c.nombre === 'Vecina')).toHaveLength(1)
  })

  it('lo mismo sin poder guardar en el navegador: también avisa antes', async () => {
    const lleno = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      corte = 'ida'
      const form = abrir()
      await enviar(form)
      expect(await pasarAviso(form, { ...OTRO, name: 'Otro vecino' })).toBeNull()
      expect(creados).toHaveLength(1)
    } finally {
      lleno.mockRestore()
    }
  })

  it('en el mismo formulario, otra clienta con el mismo NOMBRE: avisa antes y sale con otra clave (CAX-D-006)', async () => {
    corte = 'ida'
    const form = abrir()
    await enviar(form)
    const tocaya = { ...OTRO, reference: 'Casa azul', amount: '55' }
    expect(await pasarAviso(form, tocaya)).toBeNull()
    expect(post.mock.calls[1]?.[2]).not.toBe(post.mock.calls[0]?.[2])
    expect(await enviar(abrir())).toBeNull()
    expect(creados.map((c) => c.celular)).toEqual(['987654002', '987654001'])
  })

  it('en el mismo formulario, el mismo celular con otro nombre y otra casa: también avisa antes', async () => {
    corte = 'ida'
    const form = abrir()
    await enviar(form)
    expect(await pasarAviso(form, { name: 'Don Pepe', reference: 'Casa azul' })).toBeNull()
    expect(post.mock.calls[1]?.[2]).not.toBe(post.mock.calls[0]?.[2])
  })

  it('dos envíos pendientes que coinciden: pregunta antes, aunque uno saliera idéntico de esta pestaña', async () => {
    corte = 'ida'
    await enviar(abrir())
    const form = abrir()
    expect(await enviar(form, { amount: '31' })).toContain('no sabemos si entró')
    leer()
    corte = 'ida'
    await enviar(form, { amount: '31' })
    corte = 'vuelta'
    leer()
    await pasarAviso(form)
    expect(creados).toHaveLength(1)
    const enviados = post.mock.calls.length
    const nuevo = abrir()
    expect(await enviar(nuevo)).toContain('no sabemos si entró')
    expect(post).toHaveBeenCalledTimes(enviados)
    // Si insiste, sale: el aviso no se repite sin fin.
    leer()
    await enviar(nuevo)
    expect(post).toHaveBeenCalledTimes(enviados + 1)
  })

  it('la pregunta no caduca: vale a los 40 minutos, y también si otra pestaña ya soltó la clave (caso B)', async () => {
    corte = 'ida'
    await enviar(abrir())
    const clave = post.mock.calls[0]?.[2]
    await otraPestana()
    await enviar(abrir())
    vi.setSystemTime(Date.now() + 40 * 60_000)
    corte = 'ida'
    await enviar(abrir())
    expect(post).toHaveBeenCalledTimes(2)
    expect(post.mock.lastCall?.[2]).toBe(clave)

    await otraPestana()
    await enviar(abrir())
    localStorage.clear()
    vi.setSystemTime(Date.now() + 11 * 60_000)
    await enviar(abrir())
    expect(post.mock.lastCall?.[2]).toBe(clave)
  })

  it('en el mismo formulario solo se cambia el celular: sale con la misma clave, y lo de antes se recuerda (caso D)', async () => {
    corte = 'ida'
    const form = abrir()
    await enviar(form)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(post.mock.calls[1]?.[2]).toBe(post.mock.calls[0]?.[2])
    expect(await pasarAviso(abrir(), { name: 'Un tercero' })).toBeNull()
  })

  it('el celular sigue sin guardarse', async () => {
    corte = 'ida'
    await enviar(abrir())
    await enviar(abrir(), OTRO)
    const guardado = JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])
    expect(guardado).not.toContain('98765400')
  })
})
