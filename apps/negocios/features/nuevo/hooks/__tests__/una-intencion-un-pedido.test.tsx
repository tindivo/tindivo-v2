// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { Activity, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CAX-D-006 (A–D) y CAX-DE-003: una intención, un pedido. Se cuentan los pedidos que hay en el servidor, su contenido y lo
 * que sigue pendiente, no las llamadas.
 *
 * El servidor decide como la `0311` y tiene su propio reloj: una clave es de una cuenta; con el mismo cuerpo repite el
 * pedido, con otro (o si se canceló) responde 409, y si no la conoce lo crea. `recargar` deja vacía la memoria del panel;
 * `cambiarA` pasa a otra pestaña del mismo navegador y vuelve con la memoria de cada una.
 */

type Orden = { cuenta: string; clave: string; cuerpo: string; estado: string }
type Consulta =
  | 'normal'
  | 'api anterior'
  | 'sin señal'
  | 'no pudo leer'
  | 'solo aviso'
  | 'sesión vencida'

const { cuenta, tablero, avisos, red } = vi.hoisted(() => ({
  cuenta: { id: 'cajera-a' },
  tablero: { veces: 0 },
  avisos: [] as string[],
  red: {
    /** La próxima creación no llega al servidor, llega y se pierde su respuesta, o se queda por el camino. */
    corte: null as 'ida' | 'vuelta' | 'en camino' | '401' | '409' | '422' | 'sin fin' | null,
    /** Todo lo que salió hacia el servidor, llegara o no. */
    salidas: [] as { clave: string; cuerpo: string }[],
    consulta: 'normal' as Consulta,
    consultas: [] as string[],
    /** Claves por las que no contesta, aunque por las demás sí. */
    mudas: [] as string[],
    plazos: [] as unknown[],
    /** Retiene las respuestas a las consultas hasta que se cumpla. */
    espera: null as Promise<void> | null,
    ordenes: [] as Orden[],
    /** Las que salieron y todavía no llegan. */
    enCamino: [] as (() => void)[],
    /** Corta el envío que salió «sin fin». */
    vence: (_porque?: unknown) => {},
    alConsultar: null as (() => void) | null,
  },
}))

let errores: typeof import('@tindivo/api-client')

const vencida = () => {
  const detail = 'Sesión vencida'
  return new errores.ApiError({ title: detail, status: 401, code: 'unauthorized', detail } as never)
}

const rechazo = () =>
  new errores.ApiError({
    title: RECHAZO,
    status: 422,
    code: 'validation_error',
    detail: RECHAZO,
  } as never)

/** Hay un pedido reciente de ese cliente, hecho antes de que se guardaran las claves: no se crea nada. */
const reciente = () =>
  new errores.ApiError({
    title: RECIENTE,
    status: 409,
    code: 'conflict',
    detail: RECIENTE,
    previousShortId: 'ABCD2345',
  } as never)

function crear(quien: string, cuerpo: Record<string, unknown>, clave: string) {
  const { previousNotice: _, ...datos } = cuerpo
  const texto = JSON.stringify(datos)
  const antes = red.ordenes.find((o) => o.cuenta === quien && o.clave === clave)
  if (!antes) {
    red.ordenes.push({ cuenta: quien, clave, cuerpo: texto, estado: 'accepted' })
    return { data: { replayed: false } }
  }
  if (antes.cuerpo === texto && antes.estado !== 'cancelled') return { data: { replayed: true } }
  const detail =
    'Tu envío anterior ya quedó registrado. Revísalo en Pedidos antes de seguir. Solo si este es otro pedido, vuelve a tocar el botón.'
  throw new errores.ApiError({ title: detail, status: 409, code: 'conflict', detail } as never)
}

const post = async (_ruta: string, cuerpo: Record<string, unknown>, clave: string) => {
  const este = red.corte
  red.corte = null
  const quien = cuenta.id
  const { previousNotice: _, ...datos } = cuerpo
  red.salidas.push({ clave, cuerpo: JSON.stringify(datos) })
  if (este === '401') throw vencida()
  if (este === '422') throw rechazo()
  if (este === '409') throw reciente()
  // Se cierra el formulario antes de que venza el plazo.
  if (este === 'sin fin') {
    return new Promise((_, falla) => {
      red.vence = (porque) => falla(porque ?? new TypeError('Failed to fetch'))
    })
  }
  if (este === 'en camino') {
    red.enCamino.push(() => {
      try {
        crear(quien, cuerpo, clave)
      } catch {
        // Llegó tarde y la clave ya era de otro contenido: no crea nada.
      }
    })
  }
  if (este === 'ida' || este === 'en camino') throw new TypeError('Failed to fetch')
  const res = crear(quien, JSON.parse(JSON.stringify(cuerpo)), clave)
  if (este === 'vuelta') throw new TypeError('Failed to fetch')
  return res
}

const request = async (ruta: string, opciones?: { timeoutMs?: number }) => {
  const clave = ruta.split('/attempts/')[1] ?? ''
  red.consultas.push(clave)
  red.plazos.push(opciones?.timeoutMs)
  const quien = cuenta.id
  red.alConsultar?.()
  if (red.espera) await red.espera
  if (red.mudas.includes(clave)) throw new TypeError('Failed to fetch')
  if (red.consulta === 'api anterior') throw new errores.ApiHttpError(ruta, 404)
  if (red.consulta === 'sin señal') throw new TypeError('Failed to fetch')
  if (red.consulta === 'sesión vencida') throw vencida()
  if (red.consulta === 'solo aviso') return { data: { state: 'notice', order: null } }
  if (red.consulta === 'no pudo leer') return { data: { state: 'unknown', order: null } }
  const orden = red.ordenes.find((o) => o.cuenta === quien && o.clave === clave)
  if (!orden) return { data: { state: 'not_found', order: null } }
  return {
    data: { state: 'created', order: { id: 'id', shortId: 'ABCD2345', status: orden.estado } },
  }
}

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
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: () => {
      tablero.veces++
    },
  }),
}))

const X = {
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
type Pedido = typeof X
const OTRO: Pedido = { ...X, name: 'Don Pepe', phone: '911111111', reference: 'Casa azul' }

const DUDA = 'Hay un envío anterior que no sabemos si entró'
const REGISTRADO = 'Tu envío anterior ya quedó registrado'
const IGUAL = 'Un pedido igual ya quedó registrado antes'
const CORTE = 'No sabemos si el pedido entró'
/** Lo que devuelve `enviar` cuando el panel pregunta en vez de enviar. */
const PREGUNTA = '¿es el mismo o es otro?'
const RECHAZO = 'Revisa los datos del pedido'
const RECIENTE = '¿Ya lo registraste? Mira en Pedidos o Historial: #ABCD2345'
const MIN = 60_000

type Panel = typeof import('../use-create-order')
let panel: Panel
async function recargar() {
  cleanup()
  vi.resetModules()
  errores = await import('@tindivo/api-client')
  panel = await import('../use-create-order')
}
const abrir = () => renderHook(() => panel.useCreateOrder()).result
type Formulario = ReturnType<typeof abrir>

/** Cambia la hora del equipo. */
const pasa = (ms: number) => vi.setSystemTime(Date.now() + ms)
/** Pasa el tiempo de verdad: la hora y el reloj de la pestaña, que no se puede cambiar. */
let transcurrido = 0
function pasaDeVerdad(ms: number) {
  pasa(ms)
  transcurrido += ms
}
/** Toca el botón. Devuelve lo que se lee en el formulario; `null`: salió y fue al tablero. */
async function enviar(form: Formulario, pedido: Pedido): Promise<string | null> {
  // Lo que se tarda en leer un aviso: antes, otro toque no cuenta.
  pasaDeVerdad(2_000)
  const antes = tablero.veces
  await act(async () => {
    await form.current.submit(pedido, true)
  })
  return loQueSeVe(form, antes)
}
function loQueSeVe(form: Formulario, antes: number) {
  expect(form.current.busy && (form.current.isAsking || form.current.error !== null)).toBe(false)
  if (form.current.isAsking) {
    expect(form.current.error).toBeNull()
    expect(tablero.veces).toBe(antes)
    return PREGUNTA
  }
  if (form.current.error === null) expect(tablero.veces).toBe(antes + 1)
  return form.current.error
}
/** Contesta la pregunta. Devuelve lo que se lee después, como `enviar`. */
async function contestar(form: Formulario, cual: 'es el mismo' | 'es otro') {
  expect(form.current.isAsking).toBe(true)
  pasaDeVerdad(2_000)
  const antes = tablero.veces
  await act(async () => {
    await form.current.answer(cual === 'es el mismo')
  })
  return loQueSeVe(form, antes)
}

/** Toca el botón, el panel pregunta y se contesta. */
async function responder(form: Formulario, pedido: Pedido, cual: 'es el mismo' | 'es otro') {
  expect(await enviar(form, pedido)).toBe(PREGUNTA)
  return contestar(form, cual)
}

/** Toca el botón, contesta lo que le pregunten e insiste ante los avisos. */
async function insistir(form: Formulario, pedido: Pedido, cual: 'es el mismo' | 'es otro') {
  let lee = await enviar(form, pedido)
  for (let i = 0; i < 4 && (lee === PREGUNTA || lee?.includes(DUDA)); i++) {
    lee = lee === PREGUNTA ? await contestar(form, cual) : await enviar(form, pedido)
  }
  return lee
}

/**
 * El formulario vuelve a los datos de otro pendiente, y por el suyo el servidor no contesta: sale con la suya, y las dos
 * claves quedan con lo mismo.
 */
async function igualar(form: Formulario, pedido: Pedido) {
  red.mudas = [red.salidas.at(-1)?.clave ?? '']
  const lee = await insistir(form, pedido, 'es el mismo')
  red.mudas = []
  return lee
}

/** Lo que hay en el servidor, en el orden en que se creó. */
const creados = () =>
  red.ordenes.map((o) => {
    const c = JSON.parse(o.cuerpo)
    return [c.customerName, c.customerPhone, c.totalAmount]
  })
const de = (p: Pedido) => [p.name, p.phone, Number(p.amount)]
/** Las claves que siguen guardadas. */
const pendientes = () =>
  Object.keys(localStorage)
    .filter((n) => n.startsWith('tindivo:new-order-attempt:cajera-a:'))
    .map((n) => n.split(':').at(-1))
/** X sale y se corta. */
async function cortado(corte: 'ida' | 'vuelta' | 'en camino', pedido: Pedido = X) {
  const form = abrir()
  red.corte = corte
  expect(await enviar(form, pedido)).toContain(CORTE)
  return form
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T20:00:00Z') })
  transcurrido = 0
  const reloj = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => reloj() + transcurrido)
  localStorage.clear()
  sessionStorage.clear()
  cuenta.id = 'cajera-a'
  tablero.veces = 0
  avisos.length = 0
  Object.assign(red, {
    corte: null,
    consulta: 'normal',
    consultas: [],
    mudas: [],
    plazos: [],
    espera: null,
    ordenes: [],
    salidas: [],
    enCamino: [],
    alConsultar: null,
  })
  await recargar()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('con señal: ni consultas, ni avisos, ni toques de más, y no queda nada', async () => {
  expect(await enviar(abrir(), X)).toBeNull()
  expect(await enviar(abrir(), OTRO)).toBeNull()
  expect(await enviar(abrir(), X)).toBeNull()
  expect(creados()).toEqual([de(X), de(OTRO), de(X)])
  expect(red.consultas).toEqual([])
  expect(avisos).toEqual([])
  expect(localStorage).toHaveLength(0)
})

describe('A · dos envíos pendientes con los mismos datos', () => {
  /** X se corta. En otro formulario sale con 31, se corta, se corrige a 30 y entra, pero se pierde la respuesta. */
  async function dosPendientes() {
    await cortado('ida')
    const form = abrir()
    red.corte = 'ida'
    expect(await responder(form, { ...X, amount: '31' }, 'es otro')).toContain(CORTE)
    red.corte = 'vuelta'
    expect(await igualar(form, X)).toContain(CORTE)
    expect(creados()).toEqual([de(X)])
    expect(pendientes()).toHaveLength(2)
  }

  it.each([
    ['en la misma pestaña', async () => cleanup()],
    ['tras recargar', recargar],
  ])('%s: sale con la clave del que entró y no se crea otro', async (_c, seguir) => {
    await dosPendientes()
    await seguir()
    expect(await enviar(abrir(), X)).toBeNull()
    expect(creados()).toEqual([de(X)])
    expect(avisos[0]).toContain('ya estaba registrado')
    expect(pendientes()).not.toContain(red.ordenes[0]?.clave)
  })

  it.each<Consulta>([
    'sin señal',
    'no pudo leer',
  ])('sin saber de ninguno de los dos (%s) no se envía, por mucho que se insista; después se resuelve', async (consulta) => {
    await dosPendientes()
    await recargar()
    red.consulta = consulta
    const form = abrir()
    for (let i = 0; i < 3; i++) expect(await enviar(form, X)).toContain(CORTE)
    expect(creados()).toEqual([de(X)])
    red.consulta = 'normal'
    expect(await enviar(form, X)).toBeNull()
    expect(creados()).toEqual([de(X)])
  })
})

describe('A · qué clave sale cuando ninguna de las dos consta como creada', () => {
  it('la segunda sigue en camino: sale con la del último envío, y no se crea otro', async () => {
    await cortado('ida')
    const form = abrir()
    red.corte = 'ida'
    expect(await responder(form, { ...X, amount: '31' }, 'es otro')).toContain(CORTE)
    red.corte = 'en camino'
    expect(await igualar(form, X)).toContain(CORTE)
    expect(await enviar(abrir(), X)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X)])
  })

  it.each([
    ['la primera', 0],
    ['la segunda', 1],
  ])('no contesta solo por %s, que es la que entró: sale con esa', async (_c, cual) => {
    await cortado(cual === 0 ? 'en camino' : 'ida')
    const form = abrir()
    red.corte = 'ida'
    expect(await responder(form, { ...X, amount: '31' }, 'es otro')).toContain(CORTE)
    red.corte = cual === 1 ? 'vuelta' : 'ida'
    expect(await igualar(form, X)).toContain(CORTE)
    for (const llega of red.enCamino) llega()
    red.mudas = red.ordenes.map((o) => o.clave)
    expect(await enviar(abrir(), X)).toBeNull()
    expect(creados()).toEqual([de(X)])
  })

  it('el reloj retrocede entre los dos envíos: el último sigue siendo el último', async () => {
    await cortado('ida')
    pasa(-60 * MIN)
    const form = abrir()
    red.corte = 'ida'
    expect(await responder(form, { ...X, amount: '31' }, 'es otro')).toContain(CORTE)
    red.corte = 'en camino'
    expect(await igualar(form, X)).toContain(CORTE)
    expect(await enviar(abrir(), X)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X)])
  })
})

describe('el último envío no es siempre el de la clave más nueva', () => {
  const X31 = { ...X, amount: '31' }

  it('se reintentó la primera y sigue en camino: lo mismo sale con ella, y no se crea otro', async () => {
    const primero = await cortado('ida')
    const segundo = abrir()
    red.corte = 'ida'
    expect(await responder(segundo, X31, 'es otro')).toContain(CORTE)
    red.corte = 'ida'
    expect(await igualar(segundo, X)).toContain(CORTE)
    red.corte = 'en camino'
    expect(await enviar(primero, X)).toContain(CORTE)
    expect(await enviar(abrir(), X)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X)])
  })

  it('se reintentó la primera y después salió otra nueva, que sigue en camino: sale con la nueva', async () => {
    const primero = await cortado('ida')
    red.corte = 'ida'
    expect(await enviar(primero, X)).toContain(CORTE)
    const segundo = abrir()
    red.corte = 'en camino'
    expect(await responder(segundo, X31, 'es otro')).toContain(CORTE)
    expect(await enviar(primero, X31)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X31)])
  })

  it('las dejó el panel anterior, que no anota el orden: sale con la más nueva', async () => {
    await cortado('ida')
    const primera = pendientes()[0]
    const form = abrir()
    red.corte = 'ida'
    expect(await responder(form, X31, 'es otro')).toContain(CORTE)
    red.corte = 'ida'
    expect(await igualar(form, X)).toContain(CORTE)
    for (const n of Object.keys(localStorage)) {
      const { turn: _, ...antes } = JSON.parse(localStorage.getItem(n) ?? '{}')
      localStorage.setItem(n, JSON.stringify(antes))
    }
    await recargar()
    const otro = abrir()
    expect(await enviar(otro, X)).toContain(DUDA)
    expect(await enviar(otro, X)).toBeNull()
    expect(red.ordenes).toHaveLength(1)
    expect(red.ordenes[0]?.clave).not.toBe(primera)
  })
})

describe('se corrige a lo mismo que ya salió desde otro formulario', () => {
  const X31 = { ...X, amount: '31' }
  /** X se corta en uno; con 31 sale desde otro y se corta. */
  async function dosFormularios(corte: 'ida' | 'vuelta' | 'en camino') {
    const form = await cortado('ida')
    const otro = abrir()
    red.corte = corte
    expect(await responder(otro, X31, 'es otro')).toContain(CORTE)
    return form
  }

  it.each([
    'vuelta',
    'en camino',
  ] as const)('aquel %s: sale con su clave y no se crea otro', async (corte) => {
    const form = await dosFormularios(corte)
    expect(await enviar(form, X31)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X31)])
  })

  it('no contesta por ninguno: no se envía', async () => {
    const form = await dosFormularios('vuelta')
    red.consulta = 'sin señal'
    expect(await enviar(form, X31)).toContain(CORTE)
    expect(creados()).toEqual([de(X31)])
  })
})

describe('un pendiente ya avisado se sigue consultando', () => {
  /** X entró y no se supo. Sin señal se avisa por él y Don Pepe se crea. */
  async function avisado(corte: 'ida' | 'vuelta' | 'en camino' = 'vuelta') {
    await cortado(corte)
    red.consulta = 'sin señal'
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    red.consulta = 'normal'
    red.consultas = []
  }
  const X31 = { ...X, amount: '31' }

  it.each([
    ['enseguida', 0],
    ['con el reloj 8 días adelantado', 8],
    ['con el reloj 8 días atrasado', -8],
  ])('vuelve la señal y se escribe con otro monto, %s: dice que ya quedó registrado', async (_c, dias) => {
    await avisado()
    pasa(dias * 24 * 60 * MIN)
    await recargar()
    expect(await enviar(abrir(), X31)).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X), de(OTRO)])
    expect(pendientes()).toEqual([])
  })

  it('no consta y es de otro cliente: no se repite el aviso', async () => {
    await avisado('ida')
    expect(await enviar(abrir(), { ...OTRO, amount: '44' })).toBeNull()
    expect(red.consultas).toHaveLength(1)
  })

  it('no consta y es del mismo cliente: que se avisara ante Don Pepe no quita que se pregunte', async () => {
    await avisado('en camino')
    expect(await responder(abrir(), X31, 'es el mismo')).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(OTRO), de(X31)])
  })

  it('pasado un día, cuando el servidor contesta dos veces que no consta, deja de consultar sin soltar su clave', async () => {
    await avisado('ida')
    const clave = pendientes()[0]
    pasaDeVerdad(25 * 60 * MIN)
    red.consulta = 'sin señal'
    expect(await enviar(abrir(), OTRO)).toBeNull()
    pasaDeVerdad(6 * MIN)
    red.consulta = 'normal'
    expect(await enviar(abrir(), OTRO)).toBeNull()
    pasaDeVerdad(6 * MIN)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(red.consultas).toHaveLength(3)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(red.consultas).toHaveLength(3)
    expect(pendientes()).toEqual([clave])
    expect(await enviar(abrir(), X)).toBeNull()
    expect(red.ordenes.at(-1)?.clave).toBe(clave)
  })

  it('el mismo día, por muchas veces que conteste que no consta, se sigue consultando', async () => {
    await avisado('ida')
    for (let i = 1; i <= 4; i++) {
      pasaDeVerdad(30 * MIN)
      expect(await enviar(abrir(), OTRO)).toBeNull()
      expect(red.consultas).toHaveLength(i)
    }
  })

  it('el servidor dice que con esa clave solo avisó: no creará nada, y no se consulta más', async () => {
    await avisado('ida')
    red.consulta = 'solo aviso'
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(red.consultas).toHaveLength(1)
  })

  it('volvió a salir después de no constar: se empieza a contar otra vez', async () => {
    await avisado('ida')
    pasaDeVerdad(25 * 60 * MIN)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    pasaDeVerdad(6 * MIN)
    red.corte = 'en camino'
    expect(await enviar(abrir(), X)).toContain(CORTE)
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(await enviar(abrir(), X31)).toContain(REGISTRADO)
  })

  it('ya no se consultaba y vuelve a salir: se consulta otra vez', async () => {
    await avisado('ida')
    pasaDeVerdad(25 * 60 * MIN)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    pasaDeVerdad(6 * MIN)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    red.consultas = []
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(red.consultas).toEqual([])
    red.corte = 'vuelta'
    expect(await enviar(abrir(), X)).toContain(CORTE)
    expect(await enviar(abrir(), X31)).toContain(REGISTRADO)
  })

  it('otra pestaña lo resuelve mientras se consulta: el aviso no lo revive', async () => {
    await cortado('ida')
    red.alConsultar = () => localStorage.clear()
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
    expect(pendientes()).toEqual([])
  })

  it('sigue en camino y el reloj salta 8 días: que aún no conste no lo calla', async () => {
    await avisado('en camino')
    pasa(8 * 24 * 60 * MIN)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    // Solo cambia la hora del equipo: no ha pasado un minuto de verdad.
    pasa(5 * MIN)
    expect(await enviar(abrir(), OTRO)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(await enviar(abrir(), { ...X, amount: '31' })).toContain(REGISTRADO)
    expect(creados()).toContainEqual(de(X))
    expect(creados()).not.toContainEqual(de({ ...X, amount: '31' }))
  })
})

describe('el pendiente no contesta y lo nuevo es del mismo cliente', () => {
  const con = (amount: string) => ({ ...X, amount })
  /** X se corta. La consulta no contesta: se avisa, y Don Pepe se crea. */
  async function sinSenal(corte: 'ida' | 'vuelta' | '401' = 'vuelta') {
    red.consulta = 'sin señal'
    const form = abrir()
    red.corte = corte
    expect(await enviar(form, X)).not.toBeNull()
    if (corte === '401') return
    const otro = abrir()
    expect(await enviar(otro, OTRO)).toContain(DUDA)
    expect(await enviar(otro, OTRO)).toBeNull()
  }

  it('se escribe con otro monto: se avisa otra vez, y no se crea otro', async () => {
    await sinSenal()
    expect(await enviar(abrir(), con('31'))).toContain(DUDA)
    expect(creados()).toEqual([de(X), de(OTRO)])
  })

  it('una vez por datos: si insiste, sale; con otros datos se vuelve a decir', async () => {
    await sinSenal('ida')
    const form = abrir()
    expect(await enviar(form, con('31'))).toContain(DUDA)
    expect(await enviar(form, con('31'))).toBeNull()
    expect(await enviar(abrir(), con('32'))).toContain(DUDA)
    expect(await enviar(abrir(), con('32'))).toBeNull()
  })

  it('va y vuelve entre dos correcciones: cada una se dice una sola vez', async () => {
    await sinSenal('ida')
    const form = abrir()
    expect(await enviar(form, con('31'))).toContain(DUDA)
    expect(await enviar(form, con('32'))).toContain(DUDA)
    expect(await enviar(form, con('31'))).toBeNull()
  })

  it('con la API anterior, que no sabe contestar: también se avisa', async () => {
    await sinSenal()
    red.consulta = 'api anterior'
    expect(await enviar(abrir(), con('31'))).toContain(DUDA)
  })

  it('es de otro cliente: no se repite el aviso', async () => {
    await sinSenal()
    expect(await enviar(abrir(), { ...OTRO, amount: '44' })).toBeNull()
  })

  it('el servidor rechazó aquel envío (401): no entró, y no se avisa', async () => {
    await sinSenal('401')
    expect(await enviar(abrir(), con('31'))).toBeNull()
  })

  it('tras el 401 volvió a salir y la cajera se fue: ese sí pudo entrar, y se avisa', async () => {
    await sinSenal('401')
    red.corte = 'sin fin'
    const form = renderHook(() => panel.useCreateOrder())
    await act(async () => void form.result.current.submit(X, true))
    form.unmount()
    expect(await enviar(abrir(), con('31'))).toContain(DUDA)
  })
})

describe('la cajera sale con el envío en camino y escribe otro enseguida', () => {
  const X31 = { ...X, amount: '31' }
  async function saleYEscribe() {
    red.corte = 'sin fin'
    const form = renderHook(() => panel.useCreateOrder())
    await act(async () => void form.result.current.submit(X, true))
    form.unmount()
  }

  it('del mismo cliente, y no consta: se avisa una vez, aunque aquel falle mientras lo lee', async () => {
    await saleYEscribe()
    const form = abrir()
    expect(await enviar(form, X31)).toContain(DUDA)
    await act(async () => red.vence())
    expect(await enviar(form, X31)).toBeNull()
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
  })

  it('del mismo cliente, y ya entró: lo dice y no crea otro', async () => {
    await saleYEscribe()
    red.ordenes.push({
      cuenta: 'cajera-a',
      clave: pendientes()[0] ?? '',
      cuerpo: JSON.stringify({ customerName: X.name, customerPhone: X.phone, totalAmount: 30 }),
      estado: 'accepted',
    })
    expect(await enviar(abrir(), X31)).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
  })

  it('de otro cliente: ni consulta ni aviso', async () => {
    await saleYEscribe()
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(red.consultas).toEqual([])
  })
})

describe('la cajera sale mientras se consulta: el aviso no cuenta como dicho', () => {
  /** Toca el botón, se va antes de la respuesta y la respuesta llega. */
  async function seVa(pedido: Pedido) {
    let contesta = () => {}
    red.espera = new Promise((r) => {
      contesta = r
    })
    pasa(2_000)
    const form = renderHook(() => panel.useCreateOrder())
    let envio: Promise<void> = Promise.resolve()
    act(() => {
      envio = form.result.current.submit(pedido, true)
    })
    form.unmount()
    await act(async () => {
      contesta()
      await envio
    })
    red.espera = null
  }

  it.each([
    ['no consta', 'ida' as const, DUDA],
    ['entró', 'vuelta' as const, REGISTRADO],
  ])('otro pedido, y el anterior %s: se dice en el siguiente', async (_c, corte, aviso) => {
    await cortado(corte)
    await seVa(OTRO)
    expect(await enviar(abrir(), OTRO)).toContain(aviso)
  })

  it('el mismo pedido tras recargar: se vuelve a preguntar', async () => {
    await cortado('ida')
    await recargar()
    await seVa(X)
    expect(creados()).toEqual([])
    expect(await enviar(abrir(), X)).toContain(DUDA)
  })

  it('si vuelve al mismo formulario, el botón sirve y el aviso sale', async () => {
    await cortado('ida')
    let contesta = () => {}
    red.espera = new Promise((r) => {
      contesta = r
    })
    pasa(2_000)
    let modo: 'visible' | 'hidden' = 'visible'
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Activity mode={modo}>{children}</Activity>
    )
    const form = renderHook(() => panel.useCreateOrder(), { wrapper })
    let envio: Promise<void> = Promise.resolve()
    act(() => {
      envio = form.result.current.submit(OTRO, true)
    })
    modo = 'hidden'
    form.rerender()
    await act(async () => {
      contesta()
      await envio
    })
    red.espera = null
    modo = 'visible'
    form.rerender()
    expect(form.result.current.busy).toBe(false)
    expect(await enviar(form.result, OTRO)).toContain(DUDA)
  })

  it('se canceló, pero con esa clave viajaron varios: de los demás se dice en el siguiente', async () => {
    const clave = crypto.randomUUID()
    localStorage.setItem(
      `tindivo:new-order-attempt:cajera-a:${clave}`,
      JSON.stringify({ at: Date.now(), sums: ['una', 'otra'], state: 'unsure', mixed: true }),
    )
    red.ordenes.push({ cuenta: 'cajera-a', clave, cuerpo: '{}', estado: 'cancelled' })
    await seVa(OTRO)
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
    expect(pendientes()).toEqual([])
  })

  it('un recordatorio tampoco se pierde', async () => {
    const form = await cortado('ida')
    red.consulta = 'sin señal'
    expect(await enviar(form, { ...X, amount: '55' })).toBeNull()
    red.consulta = 'normal'
    await recargar()
    await seVa(OTRO)
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
  })
})

describe('un solo aviso y una sola espera por toque', () => {
  /** Lo que dejó otra pestaña: salió, se cortó y nadie lo ha dicho. */
  const deOtraPestana = () => {
    const clave = crypto.randomUUID()
    localStorage.setItem(
      `tindivo:new-order-attempt:cajera-a:${clave}`,
      JSON.stringify({ at: Date.now(), sums: ['otra'], state: 'unsure' }),
    )
    return clave
  }

  it('en el mismo formulario otro cliente, con otro pendiente de otra pestaña: un aviso por los dos', async () => {
    const form = await cortado('ida')
    const suya = pendientes()[0]
    const ajena = deOtraPestana()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(creados()).toEqual([de(OTRO)])
    expect(pendientes().sort()).toEqual([suya, ajena].sort())
  })

  it('el de este formulario y el de otra pestaña entraron: un aviso', async () => {
    const form = await cortado('vuelta')
    red.ordenes.push({
      cuenta: 'cajera-a',
      clave: deOtraPestana(),
      cuerpo: '{}',
      estado: 'accepted',
    })
    expect(await enviar(form, OTRO)).toContain(REGISTRADO)
    expect(pendientes()).toEqual([])
    expect(await enviar(form, OTRO)).toBeNull()
  })

  it('entraron, y con la clave de la otra pestaña viajaron varios: de los demás se avisa después', async () => {
    const form = await cortado('vuelta')
    const ajena = deOtraPestana()
    const nombre = `tindivo:new-order-attempt:cajera-a:${ajena}`
    const guardado = JSON.parse(localStorage.getItem(nombre) ?? '{}')
    localStorage.setItem(nombre, JSON.stringify({ ...guardado, mixed: true }))
    red.ordenes.push({ cuenta: 'cajera-a', clave: ajena, cuerpo: '{}', estado: 'accepted' })
    expect(await enviar(form, OTRO)).toContain(REGISTRADO)
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
  })

  it('entró el de este formulario y del otro no se sabe: primero lo seguro, y del otro se avisa después', async () => {
    const form = await cortado('vuelta')
    deOtraPestana()
    expect(await enviar(form, OTRO)).toContain(REGISTRADO)
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
  })

  it('un pendiente y además la clave del panel anterior: un aviso', async () => {
    await cortado('ida')
    sessionStorage.setItem(
      'tindivo:new-order-attempt',
      `11111111-1111-4111-8111-111111111111|${Date.now()}`,
    )
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
  })

  it('todas las consultas de un toque salen a la vez, con 5 segundos cada una', async () => {
    const form = await cortado('ida')
    // Otra pestaña dejó uno más, y está la clave del panel anterior.
    deOtraPestana()
    sessionStorage.setItem(
      'tindivo:new-order-attempt',
      `11111111-1111-4111-8111-111111111111|${Date.now()}`,
    )
    red.consultas = []
    red.plazos = []
    let contesta = () => {}
    red.espera = new Promise((r) => {
      contesta = r
    })
    pasa(2_000)
    let envio: Promise<void> = Promise.resolve()
    await act(async () => {
      envio = form.current.submit({ ...X, name: 'Quinta', phone: '944444444' }, true)
    })
    expect(new Set(red.consultas).size).toBe(3)
    await act(async () => {
      contesta()
      await envio
    })
    expect(red.consultas).toHaveLength(3)
    expect(red.plazos).toEqual([5000, 5000, 5000])
  })
})

describe('B · pasan más de 10 minutos y otra pestaña ya resolvió la clave', () => {
  it.each([11, 60, 26 * 60])('a los %i minutos no se crea otro', async (minutos) => {
    // Primera pestaña: X se corta.
    const una = await cortado('ida')
    // Segunda: pregunta por X y la cajera no sigue.
    const primera = panel
    vi.resetModules()
    const segunda: Panel = await import('../use-create-order')
    panel = segunda
    expect(await enviar(abrir(), X)).toContain(DUDA)
    // X se registra desde la primera.
    expect(await enviar(una, X)).toBeNull()
    expect(primera).not.toBe(segunda)
    expect(pendientes()).toEqual([])

    pasa(minutos * MIN)
    expect(await enviar(abrir(), X)).toContain(IGUAL)
    expect(creados()).toEqual([de(X)])
  })
})

describe('C · se corrige cuando el primero sí había entrado', () => {
  it.each([
    ['un dato', { ...X, amount: '45' }],
    ['dos datos', { ...X, name: 'Vecina Rosa', reference: 'Portón azul' }],
    ['los tres', OTRO],
  ])('en el mismo formulario, %s: dice que ya quedó registrado y no crea nada', async (_c, corregido) => {
    const form = await cortado('vuelta')
    expect(await enviar(form, corregido)).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
    expect(pendientes()).toEqual([])
    // Solo si la cajera dice que es otro.
    expect(await enviar(form, corregido)).toBeNull()
    expect(creados()).toEqual([de(X), de(corregido)])
    expect(await enviar(abrir(), { ...OTRO, name: 'Un tercero' })).toBeNull()
  })

  it('tras recargar, con lo mismo: va al tablero sin preguntar y sin crear otro', async () => {
    await cortado('vuelta')
    await recargar()
    expect(await enviar(abrir(), X)).toBeNull()
    expect(avisos[0]).toContain('ya estaba registrado')
    expect(creados()).toEqual([de(X)])
    expect(pendientes()).toEqual([])
  })

  it('tras recargar, con otro monto: dice que ya quedó registrado', async () => {
    await cortado('vuelta')
    await recargar()
    expect(await enviar(abrir(), { ...X, amount: '45' })).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
    expect(pendientes()).toEqual([])
  })

  it('si el primero se canceló, el corregido es un pedido nuevo: sin avisos', async () => {
    const form = await cortado('vuelta')
    if (red.ordenes[0]) red.ordenes[0].estado = 'cancelled'
    expect(await enviar(form, { ...X, amount: '45' })).toBeNull()
    expect(creados()).toHaveLength(2)
    expect(pendientes()).toEqual([])
  })
})

it('tras recargar, el mismo pedido, y el primero se canceló: es uno nuevo, sin avisos', async () => {
  await cortado('vuelta')
  if (red.ordenes[0]) red.ordenes[0].estado = 'cancelled'
  await recargar()
  expect(await enviar(abrir(), X)).toBeNull()
  expect(creados()).toEqual([de(X), de(X)])
  expect(pendientes()).toEqual([])
})

describe('D · otro pedido en el mismo formulario que conserva dos de tres datos', () => {
  const variantes: [string, Pedido][] = [
    ['otro monto', { ...X, amount: '55' }],
    ['otro celular', { ...X, phone: '987654002' }],
    ['otra casa', { ...X, reference: 'Casa azul' }],
    ['otro nombre', { ...X, name: 'Don Pepe' }],
  ]

  it.each(
    variantes,
  )('%s, y el primero no entró: «Es otro» crea este y el primero conserva su clave', async (_c, y) => {
    const form = await cortado('ida')
    const clave = pendientes()[0]
    expect(await responder(form, y, 'es otro')).toBeNull()
    expect(creados()).toEqual([de(y)])

    await recargar()
    // Tras recargar ya no se sabe de quién era: se avisa, y sigue con su clave.
    const siguiente = abrir()
    expect(await enviar(siguiente, OTRO)).toContain(DUDA)
    expect(await enviar(siguiente, OTRO)).toBeNull()
    expect(creados()).toEqual([de(y), de(OTRO)])
    expect(pendientes()).toEqual([clave])
    const otraVez = abrir()
    expect(await enviar(otraVez, X)).toContain(DUDA)
    expect(await enviar(otraVez, X)).toBeNull()
    expect(red.ordenes.at(-1)?.clave).toBe(clave)
    expect(creados()).toEqual([de(y), de(OTRO), de(X)])
  })

  it.each(variantes)('%s, y el primero sí había entrado: lo dice y no crea nada', async (_c, y) => {
    const form = await cortado('vuelta')
    expect(await enviar(form, y)).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
  })

  it.each<Consulta>([
    'api anterior',
    'sin señal',
    'no pudo leer',
  ])('%s al consultar: la misma clave decide, y el primero no se olvida', async (consulta) => {
    red.consulta = consulta
    const form = await cortado('ida')
    expect(await enviar(form, { ...X, amount: '55' })).toBeNull()
    expect(red.ordenes).toHaveLength(1)
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
  })

  it('el segundo también se corta y se reintenta: el primero sigue sin olvidarse', async () => {
    const form = await cortado('ida')
    // Sin respuesta no se pregunta: sale con la misma clave, y pudieron viajar dos.
    red.consulta = 'sin señal'
    red.corte = 'vuelta'
    const y = { ...X, amount: '55' }
    expect(await enviar(form, y)).toContain(CORTE)
    expect(await enviar(form, y)).toBeNull()
    expect(creados()).toEqual([de(y)])
    red.consulta = 'normal'
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
  })

  it('con esa clave viajaron dos, entró uno y se escribe un tercero: lo dice, y al insistir no pregunta otra vez', async () => {
    const form = await cortado('ida')
    red.consulta = 'sin señal'
    red.corte = 'vuelta'
    expect(await enviar(form, { ...X, amount: '55' })).toContain(CORTE)
    red.consulta = 'normal'
    const z = { ...X, amount: '70' }
    expect(await enviar(form, z)).toContain(REGISTRADO)
    expect(await enviar(form, z)).toBeNull()
    expect(creados()).toEqual([['Vecina', '987654001', 55], de(z)])
    // El primero, el que no entró, se recuerda en el siguiente.
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
  })

  it('sin saber del primero, llega tarde, después del corregido: no crea otro', async () => {
    const form = await cortado('en camino')
    red.consulta = 'sin señal'
    expect(await enviar(form, { ...X, amount: '55' })).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([['Vecina', '987654001', 55]])
  })

  it('la primera llega entre la consulta y el envío: tampoco', async () => {
    const form = await cortado('en camino')
    const llega = red.enCamino[0]
    // La consulta no contesta, y llega antes de que salga el corregido.
    red.consulta = 'sin señal'
    red.alConsultar = () => queueMicrotask(() => llega?.())
    expect(await enviar(form, { ...X, amount: '55' })).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
  })

  it('cambian los tres datos y el primero no entró: avisa, sale con otra clave y el primero conserva la suya', async () => {
    const form = await cortado('ida')
    const clave = pendientes()[0]
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(pendientes()).toEqual([clave])
    expect(await enviar(abrir(), X)).toBeNull()
    expect(red.ordenes.map((o) => o.clave).at(-1)).toBe(clave)
    expect(creados()).toEqual([de(OTRO), de(X)])
    expect(pendientes()).toEqual([])
  })
})

describe('CAX-DE-003 · el reloj del equipo no hace olvidar una clave', () => {
  it.each([8, 400, -400])('el reloj salta %i días: el reintento no crea otro', async (dias) => {
    await cortado('vuelta')
    pasa(dias * 24 * 60 * MIN)
    await recargar()
    await enviar(abrir(), X)
    expect(creados()).toEqual([de(X)])
  })

  it('el formulario se cerró con el envío en camino y el reloj retrocede: no se calla', async () => {
    red.corte = 'sin fin'
    const form = abrir()
    await act(async () => void form.current.submit(X, true))
    pasa(-8 * 24 * 60 * MIN)
    await recargar()
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
  })

  it.each([
    8, -8,
  ])('el reloj salta %i días y va otro pedido: se dice, y el primero conserva su clave', async (dias) => {
    await cortado('ida')
    const clave = pendientes()[0]
    pasa(dias * 24 * 60 * MIN)
    await recargar()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(pendientes()).toEqual([clave])
  })
})

describe('otro pedido con uno pendiente de otro formulario', () => {
  it('el pendiente había entrado: lo dice, se suelta y no vuelve a salir', async () => {
    await cortado('vuelta')
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(REGISTRADO)
    expect(pendientes()).toEqual([])
    expect(await enviar(form, OTRO)).toBeNull()
    expect(creados()).toEqual([de(X), de(OTRO)])
  })

  it('con esa clave viajaron dos y entró uno: del otro se avisa', async () => {
    const primero = await cortado('ida')
    red.consulta = 'sin señal'
    red.corte = 'vuelta'
    expect(await enviar(primero, { ...X, amount: '55' })).toContain(CORTE)
    red.consulta = 'normal'
    await recargar()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(pendientes()).toEqual([])
    expect(creados()).toEqual([['Vecina', '987654001', 55], de(OTRO)])
  })

  it('sin contestar por él: avisa y conserva su clave; al volver a escribirlo no se duplica', async () => {
    await cortado('vuelta')
    red.consulta = 'sin señal'
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(await enviar(abrir(), X)).toBeNull()
    expect(creados()).toEqual([de(X), de(OTRO)])
  })
})

describe('la clave que dejó el panel anterior, con la consulta (D-R2-1)', () => {
  const VIEJA = '11111111-1111-4111-8111-111111111111'
  beforeEach(() => sessionStorage.setItem('tindivo:new-order-attempt', `${VIEJA}|${Date.now()}`))

  it('entró el mismo pedido: va al tablero sin preguntar', async () => {
    const vieja = abrir()
    red.corte = 'vuelta'
    vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(VIEJA)
    sessionStorage.clear()
    await enviar(vieja, X)
    localStorage.clear()
    sessionStorage.setItem('tindivo:new-order-attempt', `${VIEJA}|${Date.now()}`)
    await recargar()
    expect(await enviar(abrir(), X)).toBeNull()
    expect(creados()).toEqual([de(X)])
  })

  it('no consta: avisa una vez y sale con ella', async () => {
    const form = abrir()
    expect(await enviar(form, X)).toContain(DUDA)
    expect(await enviar(form, X)).toBeNull()
    expect(red.ordenes.map((o) => o.clave)).toEqual([VIEJA])
  })

  it('hay además un envío de este cliente: no se sabe de cuál se habla, y avisa', async () => {
    sessionStorage.clear()
    const form = await cortado('ida')
    sessionStorage.setItem('tindivo:new-order-attempt', `${VIEJA}|${Date.now()}`)
    expect(await enviar(form, { ...X, amount: '31' })).toContain(DUDA)
  })

  it('su pedido se canceló: no se usa ni se avisa', async () => {
    red.ordenes.push({ cuenta: 'cajera-a', clave: VIEJA, cuerpo: '{}', estado: 'cancelled' })
    expect(await enviar(abrir(), X)).toBeNull()
    expect(red.ordenes.at(-1)?.clave).not.toBe(VIEJA)
  })
})

it('dos pendientes iguales, uno de un pedido que se canceló: sale con la otra clave', async () => {
  await cortado('en camino')
  const form = abrir()
  red.corte = 'ida'
  expect(await responder(form, { ...X, amount: '31' }, 'es otro')).toContain(CORTE)
  red.corte = 'ida'
  expect(await igualar(form, X)).toContain(CORTE)
  for (const llega of red.enCamino) llega()
  if (red.ordenes[0]) red.ordenes[0].estado = 'cancelled'
  expect(pendientes()).toHaveLength(2)
  expect(await enviar(abrir(), X)).toBeNull()
  expect(red.ordenes.map((o) => o.estado)).toEqual(['cancelled', 'accepted'])
  expect(creados()).toEqual([de(X), de(X)])
})

it('con esa clave solo se recibió el aviso de un posible repetido: lo corregido sale con otra', async () => {
  const form = await cortado('ida')
  const clave = pendientes()[0]
  red.consulta = 'solo aviso'
  const y = { ...X, amount: '55' }
  expect(await enviar(form, y)).toContain(DUDA)
  expect(await enviar(form, y)).toBeNull()
  expect(red.ordenes[0]?.clave).not.toBe(clave)
  expect(creados()).toEqual([de(y)])
})

it('401 al consultar: dice que la sesión venció y no envía nada', async () => {
  const form = await cortado('ida')
  red.consulta = 'sesión vencida'
  expect(await enviar(form, { ...X, amount: '55' })).toContain('Sesión vencida')
  expect(creados()).toEqual([])
  expect(pendientes()).toHaveLength(1)
})

it('401 al primer envío: al volver a entrar sale con la misma clave, sin avisos', async () => {
  const form = abrir()
  red.corte = '401'
  expect(await enviar(form, X)).toContain('Sesión vencida')
  const clave = pendientes()[0]
  expect(await enviar(form, X)).toBeNull()
  expect(red.ordenes.map((o) => o.clave)).toEqual([clave])
  expect(pendientes()).toEqual([])
})

it('mientras se consulta entra otra cajera: no sale nada a su nombre', async () => {
  const form = await cortado('ida')
  red.alConsultar = () => {
    cuenta.id = 'cajera-b'
  }
  await act(async () => {
    await form.current.submit({ ...X, amount: '55' }, true)
  })
  expect(creados()).toEqual([])
  expect(tablero.veces).toBe(0)
  expect(form.current.busy).toBe(false)
  expect(pendientes()).toHaveLength(1)
})

it('dos pestañas con el mismo pedido y la respuesta perdida en las dos: uno solo', async () => {
  const una = await cortado('vuelta')
  vi.resetModules()
  panel = await import('../use-create-order')
  const otra = abrir()
  red.corte = 'vuelta'
  expect(await enviar(otra, X)).toContain(CORTE)
  expect(await enviar(una, X)).toBeNull()
  // La primera ya soltó la clave: la segunda la recuerda.
  expect(await enviar(abrir(), X)).toBeNull()
  expect(creados()).toEqual([de(X)])
})

it('otra pestaña usó esa clave con otro celular y entró: al escribirlo en la primera no se duplica', async () => {
  await cortado('ida')
  vi.resetModules()
  const primera = panel
  panel = await import('../use-create-order')
  const y = { ...X, phone: '987654002' }
  const otra = abrir()
  expect(await enviar(otra, y)).toContain(DUDA)
  red.corte = 'vuelta'
  expect(await enviar(otra, y)).toContain(CORTE)
  panel = primera
  expect(await enviar(abrir(), y)).toBeNull()
  expect(creados()).toEqual([de(y)])
})

it('sin poder guardar en el navegador, otro formulario de la pestaña tampoco duplica ni olvida', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('lleno', 'QuotaExceededError')
  })
  await cortado('vuelta')
  expect(await enviar(abrir(), X)).toBeNull()
  expect(creados()).toEqual([de(X)])
  // Entró y ya consta: no queda aviso.
  expect(await enviar(abrir(), OTRO)).toBeNull()

  await cortado('ida', { ...X, amount: '55' })
  const form = abrir()
  expect(await enviar(form, OTRO)).toContain(DUDA)
  expect(await enviar(form, OTRO)).toBeNull()
})

describe('el envío anterior no entró y los datos cambiaron: se pregunta si es el mismo pedido', () => {
  const X31 = { ...X, amount: '31' }
  const llegaTarde = () => {
    for (const llega of red.enCamino) llega()
  }

  it('en el mismo formulario: pregunta y no envía nada hasta que se conteste', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    // Con la pregunta abierta el botón no envía, ni siquiera lo de antes.
    expect(await enviar(form, X)).toBe(PREGUNTA)
    expect(creados()).toEqual([])
    expect(pendientes()).toHaveLength(1)
    expect(await contestar(form, 'es el mismo')).toBeNull()
    expect(creados()).toEqual([de(X31)])
  })

  it('«Es el mismo»: sale con la clave de aquel, no queda ningún recordatorio, y si el viejo llega tarde no crea otro', async () => {
    const form = await cortado('en camino')
    const [clave] = pendientes()
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    expect(await contestar(form, 'es el mismo')).toBeNull()
    expect(red.ordenes[0]?.clave).toBe(clave)
    llegaTarde()
    expect(creados()).toEqual([de(X31)])
    expect(pendientes()).toEqual([])
    expect(await enviar(abrir(), OTRO)).toBeNull()
  })

  it('«Es el mismo», y el viejo llega mientras ella lo piensa: dice que ya quedó registrado y hay uno solo', async () => {
    const form = await cortado('en camino')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    llegaTarde()
    expect(await contestar(form, 'es el mismo')).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
  })

  it('«Es otro»: sale con una clave nueva, y si el viejo llega tarde están los dos', async () => {
    const form = await cortado('en camino')
    const [clave] = pendientes()
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    expect(await contestar(form, 'es otro')).toBeNull()
    expect(red.ordenes[0]?.clave).not.toBe(clave)
    expect(pendientes()).toEqual([clave])
    llegaTarde()
    expect(creados()).toEqual([de(X31), de(X)])
    // El viejo se vuelve a escribir, porque «no entró»: su clave dice que ya está.
    expect(await enviar(abrir(), X)).toBeNull()
    expect(avisos[0]).toContain('ya estaba registrado')
    expect(creados()).toHaveLength(2)
  })

  it('«Es otro», y el viejo llega mientras ella lo piensa: ya no es verdad que no entró, y se dice antes de crear el otro', async () => {
    const form = await cortado('en camino')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    llegaTarde()
    expect(await contestar(form, 'es otro')).toContain(REGISTRADO)
    expect(creados()).toEqual([de(X)])
    expect(await enviar(form, X31)).toBeNull()
    expect(creados()).toEqual([de(X), de(X31)])
  })

  it('«Es otro» y se va la señal al contestar: sale con la clave nueva', async () => {
    const form = await cortado('en camino')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    red.consulta = 'sin señal'
    expect(await contestar(form, 'es otro')).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(X31), de(X)])
  })

  it('«Es el mismo» y se corta otra vez: repetirlo no pregunta; cambiarlo de nuevo, sí, y sigue siendo uno', async () => {
    const form = await cortado('en camino')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    red.corte = 'en camino'
    expect(await contestar(form, 'es el mismo')).toContain(CORTE)
    red.corte = 'ida'
    expect(await enviar(form, X31)).toContain(CORTE)
    const X32 = { ...X, amount: '32' }
    expect(await enviar(form, X32)).toBe(PREGUNTA)
    expect(await contestar(form, 'es el mismo')).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(X32)])
    expect(pendientes()).toEqual([])
  })

  it('«Es otro» y se corta: repetirlo no vuelve a preguntar por el primero', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    red.corte = 'ida'
    expect(await contestar(form, 'es otro')).toContain(CORTE)
    expect(await enviar(form, X31)).toBeNull()
    expect(creados()).toEqual([de(X31)])
  })

  it.each([
    'es el mismo',
    'es otro',
  ] as const)('desde otro formulario, del mismo cliente: también pregunta, y con «%s» cuadra aunque llegue tarde', async (cual) => {
    await cortado('en camino')
    cleanup()
    const form = abrir()
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    expect(await contestar(form, cual)).toBeNull()
    llegaTarde()
    expect(creados()).toEqual(cual === 'es otro' ? [de(X31), de(X)] : [de(X31)])
  })

  it('los datos no cambiaron: no pregunta, ni aquí ni en otro formulario', async () => {
    const form = await cortado('ida')
    red.corte = 'ida'
    expect(await enviar(form, X)).toContain(CORTE)
    expect(await enviar(abrir(), X)).toBeNull()
    expect(creados()).toEqual([de(X)])
  })

  it.each<[string, () => Promise<Formulario>, Pedido]>([
    [
      'no se sabe si entró',
      async () => {
        const form = await cortado('ida')
        red.consulta = 'sin señal'
        return form
      },
      X31,
    ],
    ['entró', () => cortado('vuelta'), X31],
    [
      'es de otro cliente y otro formulario',
      async () => {
        await cortado('ida')
        return abrir()
      },
      OTRO,
    ],
    [
      'fue un 401, que no pudo entrar',
      async () => {
        const form = abrir()
        red.corte = '401'
        expect(await enviar(form, X)).not.toBeNull()
        return form
      },
      X31,
    ],
  ])('no pregunta si %s (control)', async (_c, preparar, nuevo) => {
    const form = await preparar()
    expect(await enviar(form, nuevo)).not.toBe(PREGUNTA)
  })

  it('un doble toque en «Pedir moto» no contesta la pregunta', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    await act(async () => {
      await form.current.answer(false)
    })
    expect(form.current.isAsking).toBe(true)
    expect(creados()).toEqual([])
  })

  it('un doble toque en la respuesta crea uno solo', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    pasaDeVerdad(2_000)
    const { answer } = form.current
    await act(async () => {
      await Promise.all([answer(false), answer(false)])
    })
    expect(creados()).toEqual([de(X31)])
  })

  it('entra otra cuenta con la pregunta abierta: contestar no crea nada a su nombre', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    cuenta.id = 'cajera-b'
    await contestar(form, 'es otro')
    expect(form.current.isAsking).toBe(false)
    expect(form.current.error).not.toBeNull()
    expect(creados()).toEqual([])
  })

  it('se va sin contestar: la próxima vez se le pregunta', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    cleanup()
    expect(await enviar(abrir(), X31)).toBe(PREGUNTA)
  })
})

describe('H1 · contestar por otro pedido no calla la pregunta del mismo cliente', () => {
  const X31 = { ...X, amount: '31' }
  const X32 = { ...X, amount: '32' }
  const llegaTarde = () => {
    for (const llega of red.enCamino) llega()
  }

  it('Vecina se corta, sale Don Pepe en su formulario, y vuelve Vecina con otro monto: pregunta', async () => {
    const form = await cortado('en camino')
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(await responder(abrir(), X31, 'es el mismo')).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(OTRO), de(X31)])
  })

  it('con Don Pepe en otro formulario, tras el aviso de duda: también', async () => {
    await cortado('en camino')
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    expect(await enviar(form, OTRO)).toBeNull()
    expect(await responder(abrir(), X31, 'es el mismo')).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(OTRO), de(X31)])
  })

  it('Vecina tenía dos: tras «Es otro», el que no entró se vuelve a escribir cambiado, y también pregunta', async () => {
    const form = await cortado('en camino')
    expect(await responder(form, X31, 'es otro')).toBeNull()
    expect(await responder(abrir(), X32, 'es el mismo')).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(X31), de(X32)])
  })

  it('fue un 401, que no pudo entrar: no pregunta, ni en otro formulario (control)', async () => {
    red.corte = '401'
    expect(await enviar(abrir(), X)).not.toBeNull()
    expect(await enviar(abrir(), X31)).toBeNull()
  })
})

describe('H2 · la hora del equipo retrocede: los botones siguen respondiendo', () => {
  it.each([-60 * MIN, 60 * MIN])('salta %i ms tras un aviso y tras la pregunta', async (salto) => {
    await cortado('ida')
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    pasa(salto)
    expect(await enviar(form, OTRO)).toBeNull()
    const otro = abrir()
    expect(await enviar(otro, { ...X, amount: '31' })).toBe(PREGUNTA)
    pasa(salto)
    expect(await contestar(otro, 'es el mismo')).toBeNull()
  })

  it('el primer toque nada más cargar la página cuenta', async () => {
    const form = abrir()
    vi.spyOn(performance, 'now').mockReturnValue(300)
    await act(async () => {
      await form.current.submit(X, true)
    })
    expect(creados()).toEqual([de(X)])
  })

  it('la hora se adelanta: un doble toque sigue sin contestar', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, { ...X, amount: '31' })).toBe(PREGUNTA)
    pasa(60 * MIN)
    await act(async () => {
      await form.current.answer(false)
    })
    expect(form.current.isAsking).toBe(true)
  })
})

describe('H3 · el servidor rechaza los datos y ella los cambia', () => {
  const X31 = { ...X, amount: '31' }
  const X32 = { ...X, amount: '32' }
  const X33 = { ...X, amount: '33' }

  it('tras «Es el mismo»: lo mismo sale sin preguntar; si lo corrige, se pregunta y sale con la misma clave', async () => {
    const form = await cortado('en camino')
    red.corte = '422'
    expect(await responder(form, X31, 'es el mismo')).toContain(RECHAZO)
    red.corte = '422'
    expect(await enviar(form, X31)).toContain(RECHAZO)
    red.corte = '422'
    expect(await responder(form, X32, 'es el mismo')).toContain(RECHAZO)
    expect(await responder(form, X33, 'es el mismo')).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X33)])
    expect(pendientes()).toEqual([])
  })

  it.each([
    '422',
    '401',
  ] as const)('tras «Es el mismo» y un %s escribe otro pedido de ese cliente: no se lleva la clave del primero', async (corte) => {
    const form = await cortado('en camino')
    red.corte = corte
    await responder(form, X31, 'es el mismo')
    red.corte = 'en camino'
    expect(await insistir(form, X32, 'es otro')).toContain(CORTE)
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X), de(X32)])
  })

  it('tras «Es otro» se avisa: puede escribir ahora el que no entró o corregir el rechazado, y no se sabe cuál', async () => {
    const form = await cortado('en camino')
    red.corte = '422'
    expect(await responder(form, X31, 'es otro')).toContain(RECHAZO)
    expect(await enviar(form, X32)).toContain(DUDA)
    expect(await enviar(form, X32)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X32), de(X)])
  })

  it('rechaza el reintento y aún no había contestado: se pregunta', async () => {
    const form = await cortado('ida')
    red.corte = '422'
    expect(await enviar(form, X)).toContain(RECHAZO)
    expect(await enviar(form, X31)).toBe(PREGUNTA)
  })

  it('lo que escribe después es de otro cliente: avisa, y sale con otra clave', async () => {
    const form = await cortado('ida')
    red.corte = '422'
    expect(await responder(form, X31, 'es el mismo')).toContain(RECHAZO)
    expect(await enviar(form, OTRO)).toContain(DUDA)
    const [clave] = pendientes()
    expect(await enviar(form, OTRO)).toBeNull()
    expect(red.ordenes[0]?.clave).not.toBe(clave)
  })

  it('tras el rechazo sale y se corta: si lo cambia otra vez, se pregunta', async () => {
    const form = await cortado('ida')
    red.corte = '422'
    expect(await responder(form, X31, 'es el mismo')).toContain(RECHAZO)
    red.corte = 'ida'
    expect(await responder(form, X32, 'es el mismo')).toContain(CORTE)
    expect(await enviar(form, X33)).toBe(PREGUNTA)
  })
})

it('«Es otro», y el viejo llega entre la consulta y el envío: están los dos, y volver a escribir el viejo no crea otro', async () => {
  const X31 = { ...X, amount: '31' }
  const form = await cortado('en camino')
  expect(await enviar(form, X31)).toBe(PREGUNTA)
  const llega = red.enCamino[0]
  // Después de contestar `not_found`.
  red.alConsultar = () => queueMicrotask(() => llega?.())
  expect(await contestar(form, 'es otro')).toBeNull()
  red.alConsultar = null
  expect(creados()).toEqual([de(X), de(X31)])
  expect(await enviar(abrir(), X)).toBeNull()
  expect(avisos[0]).toContain('ya estaba registrado')
  expect(creados()).toHaveLength(2)
})

describe('tras recargar o en otra pestaña no se sabe de quién era: el aviso se repite mientras aún pueda llegar', () => {
  const X31 = { ...X, amount: '31' }
  const TERCERO = { ...X, name: 'Tercero', phone: '922222222', reference: 'Otra' }
  /** Lee el aviso, mira Pedidos, no está, e insiste. */
  async function avisaYSale(form: Formulario, pedido: Pedido) {
    expect(await enviar(form, pedido)).toContain(DUDA)
    expect(await enviar(form, pedido)).toBeNull()
  }
  /** Vecina se corta, se recarga, y se avisa por ella al escribir a Don Pepe. */
  async function recargado(corte: 'ida' | 'vuelta' | 'en camino' = 'en camino') {
    await cortado(corte)
    await recargar()
    await avisaYSale(abrir(), OTRO)
  }

  it('Vecina con otro monto, con aquel aún en camino: avisa antes de crear otro', async () => {
    await recargado()
    expect(await enviar(abrir(), X31)).toContain(DUDA)
    expect(creados()).toEqual([de(OTRO)])
  })

  it('se avisó antes de recargar: también', async () => {
    await cortado('en camino')
    const form = abrir()
    await avisaYSale(form, OTRO)
    await recargar()
    expect(await enviar(abrir(), X31)).toContain(DUDA)
  })

  it('en otra pestaña: también', async () => {
    await cortado('en camino')
    vi.resetModules()
    panel = await import('../use-create-order')
    await avisaYSale(abrir(), OTRO)
    expect(await enviar(abrir(), X31)).toContain(DUDA)
  })

  it('con los mismos datos se dice una vez, aunque se corte y se reintente en otro formulario', async () => {
    await cortado('en camino')
    await recargar()
    const form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    red.corte = 'ida'
    expect(await enviar(form, OTRO)).toContain(CORTE)
    expect(await enviar(abrir(), OTRO)).toBeNull()
  })

  it('a los 6 minutos del primer «no consta» se calla; que salte la hora del equipo no los cuenta', async () => {
    await recargado('ida')
    pasa(60 * MIN)
    await avisaYSale(abrir(), X31)
    pasaDeVerdad(5 * MIN)
    await avisaYSale(abrir(), { ...X, amount: '33' })
    pasaDeVerdad(MIN)
    expect(await enviar(abrir(), { ...X, amount: '32' })).toBeNull()
  })

  it('los 6 minutos cuentan desde el primer «no consta», aunque entonces se avisara por primera vez', async () => {
    await cortado('ida')
    await recargar()
    // Lee el aviso y sale sin insistir.
    expect(await enviar(abrir(), OTRO)).toContain(DUDA)
    pasaDeVerdad(6 * MIN)
    expect(await enviar(abrir(), X31)).toBeNull()
  })

  it('entra: se dice que ya quedó registrado, y no se repite más', async () => {
    await recargado()
    for (const llega of red.enCamino) llega()
    const form = abrir()
    expect(await enviar(form, X31)).toContain(REGISTRADO)
    expect(await enviar(form, X31)).toBeNull()
    expect(await enviar(abrir(), TERCERO)).toBeNull()
  })

  it('volvió a salir desde otra pestaña: los 6 minutos empiezan otra vez', async () => {
    await recargado('ida')
    pasaDeVerdad(6 * MIN)
    const esta = panel
    vi.resetModules()
    panel = await import('../use-create-order')
    const form = abrir()
    expect(await enviar(form, X)).toContain(DUDA)
    red.corte = 'en camino'
    expect(await enviar(form, X)).toContain(CORTE)
    panel = esta
    await avisaYSale(abrir(), TERCERO)
    expect(await enviar(abrir(), X31)).toContain(DUDA)
  })

  it('fue un 401, que no pudo entrar: tras recargar tampoco se avisa', async () => {
    red.corte = '401'
    expect(await enviar(abrir(), X)).not.toBeNull()
    await recargar()
    expect(await enviar(abrir(), OTRO)).toBeNull()
    expect(await enviar(abrir(), X31)).toBeNull()
  })

  it('no se pierde ningún pedido: avisa, pero nunca sale con la clave de aquel', async () => {
    await cortado('en camino')
    const [clave] = pendientes()
    await recargar()
    // Don Pepe se rechaza, se recarga y se vuelve a escribir: «el anterior no entró» es verdad del suyo, no del de Vecina.
    let form = abrir()
    expect(await enviar(form, OTRO)).toContain(DUDA)
    red.corte = '422'
    expect(await enviar(form, OTRO)).toContain(RECHAZO)
    await recargar()
    form = abrir()
    await avisaYSale(form, { ...OTRO, amount: '32' })
    expect(red.salidas.slice(1).map((s) => s.clave)).not.toContain(clave)
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de({ ...OTRO, amount: '32' }), de(X)])
    expect(await enviar(abrir(), TERCERO)).toContain(REGISTRADO)
  })
})

describe('solo se pregunta por un envío que consta que es de este cliente, y que es el único', () => {
  const X31 = { ...X, amount: '31' }
  const X32 = { ...X, amount: '32' }
  const PEPE = { ...OTRO, amount: '40' }
  const llegaTarde = () => {
    for (const llega of red.enCamino) llega()
  }

  it('Vecina, Don Pepe y Vecina en el mismo formulario: «Es el mismo» no se lleva la clave de Don Pepe', async () => {
    const form = await cortado('ida')
    red.corte = null
    let lee = await enviar(form, PEPE)
    red.corte = 'en camino'
    lee = lee === PREGUNTA ? await contestar(form, 'es otro') : await enviar(form, PEPE)
    expect(lee).toContain(CORTE)
    expect(await insistir(form, X31, 'es el mismo')).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(X31), de(PEPE)])
  })

  it('el de este formulario era de otro cliente: avisa, no pregunta, y sale con otra clave', async () => {
    const form = await cortado('en camino')
    expect(await enviar(form, PEPE)).toContain(DUDA)
    expect(await enviar(form, PEPE)).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(PEPE), de(X)])
  })

  it('dos envíos del mismo cliente: no se sabe de cuál se habla, y avisa', async () => {
    const form = await cortado('en camino')
    red.corte = 'en camino'
    expect(await responder(form, X31, 'es otro')).toContain(CORTE)
    expect(await enviar(form, X32)).toContain(DUDA)
    expect(await enviar(form, X32)).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(X32), de(X), de(X31)])
  })

  it('hay otro de otra pestaña, que puede ser del mismo cliente: avisa', async () => {
    const form = await cortado('ida')
    const esta = panel
    vi.resetModules()
    panel = await import('../use-create-order')
    expect(await insistir(abrir(), PEPE, 'es otro')).toBeNull()
    red.corte = 'ida'
    expect(await insistir(abrir(), { ...PEPE, amount: '41' }, 'es otro')).toContain(CORTE)
    panel = esta
    expect(await enviar(form, X31)).toContain(DUDA)
  })

  it('después recibió el aviso de un pedido reciente: tampoco se sabe de cuál se habla', async () => {
    const form = await cortado('en camino')
    red.corte = '409'
    expect(await responder(form, X31, 'es otro')).toContain(RECIENTE)
    expect(await enviar(form, X32)).toContain(DUDA)
  })

  it('con su clave viajaron dos, los dos de este cliente: avisa', async () => {
    const form = await cortado('en camino')
    red.consulta = 'sin señal'
    red.corte = 'ida'
    expect(await enviar(form, X31)).toContain(CORTE)
    red.consulta = 'normal'
    expect(await enviar(form, X32)).toContain(DUDA)
  })

  it('hay además un recordatorio, que no dice de quién es: avisa', async () => {
    await cortado('ida', PEPE)
    const form = abrir()
    red.corte = 'ida'
    expect(await insistir(form, X, 'es otro')).toContain(CORTE)
    red.mudas = [red.salidas.at(-1)?.clave ?? '']
    expect(await insistir(form, X31, 'es otro')).toBeNull()
    expect(await enviar(abrir(), { ...PEPE, amount: '41' })).toContain(DUDA)
  })

  it('sin celular ni referencia no son el mismo cliente por no tenerlos', async () => {
    const sinDatos = { phone: '', reference: '' }
    const form = await cortado('ida', { ...X, ...sinDatos })
    expect(await enviar(form, { ...PEPE, ...sinDatos })).toContain(DUDA)
  })

  it('otra pestaña usó su clave para otro celular mientras ella contestaba: avisa, y no se pierde', async () => {
    const form = await cortado('ida')
    expect(await enviar(form, X31)).toBe(PREGUNTA)
    const esta = panel
    vi.resetModules()
    panel = await import('../use-create-order')
    const vecino = { ...X, phone: '987654077' }
    red.corte = 'en camino'
    expect(await insistir(abrir(), vecino, 'es otro')).toContain(CORTE)
    panel = esta
    expect(await contestar(form, 'es el mismo')).toContain(DUDA)
    expect(await enviar(form, X31)).toBeNull()
    llegaTarde()
    expect(creados()).toEqual([de(X31), de(vecino)])
  })

  it('se le rechazó uno a otro cliente: por el de este se sigue preguntando (control)', async () => {
    await cortado('ida')
    red.corte = '422'
    expect(await insistir(abrir(), PEPE, 'es otro')).toContain(RECHAZO)
    expect(await enviar(abrir(), X31)).toBe(PREGUNTA)
  })
})

describe('un rechazo que llega tarde no dice nada del envío que salió después con la misma clave', () => {
  it.each([
    ['401', () => vencida()],
    ['422', () => rechazo()],
  ])('%s', async (_c, porque) => {
    red.corte = 'sin fin'
    const primero = renderHook(() => panel.useCreateOrder())
    await act(async () => void primero.result.current.submit(X, true))
    primero.unmount()
    red.corte = 'en camino'
    expect(await enviar(abrir(), X)).toContain(CORTE)
    await act(async () => red.vence(porque()))
    pasaDeVerdad(MIN)
    expect(pendientes()).toHaveLength(1)
    expect(await responder(abrir(), { ...X, amount: '31' }, 'es el mismo')).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de({ ...X, amount: '31' })])
  })
})

it('corregir tras un 401 avisa antes del otro envío pendiente del mismo cliente', async () => {
  await cortado('en camino')
  const form = abrir()
  red.corte = '401'
  expect(await insistir(form, { ...X, amount: '45' }, 'es otro')).toContain('Sesión vencida')
  expect(await enviar(form, { ...X, amount: '46' })).toContain(DUDA)
  expect(await enviar(form, { ...X, amount: '46' })).toBeNull()
  // El del 401 no entró: se corrige con su clave.
  expect(pendientes()).toHaveLength(1)
})

it('corregir tras un 401 olvida lo rechazado: volver a escribirlo no se lleva la clave del que está en camino', async () => {
  const form = abrir()
  red.corte = '401'
  expect(await enviar(form, X)).toContain('Sesión vencida')
  red.corte = 'en camino'
  const otro = { ...X, amount: '31' }
  expect(await enviar(form, otro)).toContain(CORTE)
  expect(await insistir(abrir(), X, 'es otro')).toBeNull()
  for (const llega of red.enCamino) llega()
  expect(creados()).toEqual([de(X), de(otro)])
})

describe('otra pestaña usa la clave de este formulario', () => {
  /** Lo que se haga dentro pasa en otra pestaña, y se vuelve a esta. */
  async function enOtraPestana(hacer: () => Promise<void>) {
    const esta = panel
    vi.resetModules()
    panel = await import('../use-create-order')
    await hacer()
    panel = esta
  }
  const X31 = { ...X, amount: '31' }

  it('ya la resolvió, y el servidor no contesta: se avisa una vez y el siguiente cliente sale', async () => {
    const form = await cortado('ida')
    await enOtraPestana(async () => {
      expect(await insistir(abrir(), X, 'es otro')).toBeNull()
    })
    red.consulta = 'sin señal'
    // El recordatorio que dejó la otra pestaña: una vez, aunque cambie los datos.
    expect(await enviar(form, OTRO)).toContain(DUDA)
    const corregido = { ...OTRO, amount: '41' }
    expect(await enviar(form, corregido)).toBeNull()
    expect(creados()).toEqual([de(X), de(corregido)])
  })

  it('ya resolvió otra con estos mismos datos, y la API es la anterior: avisa una vez y sale', async () => {
    await cortado('ida')
    const form = abrir()
    red.corte = 'ida'
    expect(await insistir(form, X31, 'es otro')).toContain(CORTE)
    red.consulta = 'api anterior'
    await enOtraPestana(async () => {
      expect(await insistir(abrir(), X, 'es otro')).toBeNull()
    })
    expect(await enviar(form, X)).toContain(DUDA)
    expect(await enviar(form, X)).toBeNull()
  })

  it('con ella viajó además otro pedido: corregir sin respuesta del servidor avisa, y no se pierde', async () => {
    const form = await cortado('ida')
    const vecino = { ...X, phone: '987654077' }
    await enOtraPestana(async () => {
      const suyo = abrir()
      red.corte = 'ida'
      expect(await insistir(suyo, vecino, 'es otro')).toContain(CORTE)
      red.consulta = 'sin señal'
      red.corte = 'en camino'
      expect(await enviar(suyo, { ...vecino, amount: '45' })).toContain(CORTE)
    })
    expect(await enviar(form, X31)).toContain(DUDA)
    expect(await enviar(form, X31)).toBeNull()
    for (const llega of red.enCamino) llega()
    expect(creados()).toEqual([de(X31), de({ ...vecino, amount: '45' })])
  })
})

it('la sesión venció al consultar: «tu envío anterior» puede ser ese, que no salió. Avisa, y no se pierde el otro', async () => {
  await cortado('en camino')
  const form = abrir()
  red.consulta = 'sesión vencida'
  expect(await enviar(form, { ...X, amount: '50' })).toContain('Sesión vencida')
  red.consulta = 'normal'
  const corregido = { ...X, amount: '51' }
  expect(await insistir(form, corregido, 'es el mismo')).toBeNull()
  for (const llega of red.enCamino) llega()
  expect(creados()).toEqual([de(corregido), de(X)])
})

it('tras un 401 vuelve a salir y se recarga antes de la respuesta: se avisa como de cualquier otro', async () => {
  const form = abrir()
  red.corte = '401'
  expect(await enviar(form, X)).toContain('Sesión vencida')
  red.corte = 'sin fin'
  await act(async () => void form.current.submit(X, true))
  await recargar()
  pasaDeVerdad(MIN)
  red.consulta = 'sin señal'
  expect(await enviar(abrir(), OTRO)).toContain(DUDA)
})

describe('quién es el mismo cliente', () => {
  it('el nombre y la referencia se comparan sin mayúsculas, tildes ni espacios de más', async () => {
    await cortado('ida')
    const otraVez = {
      ...X,
      name: 'VECINA',
      reference: 'porton   verde',
      phone: '987654009',
      amount: '31',
    }
    expect(await enviar(abrir(), otraVez)).toBe(PREGUNTA)
  })

  it('solo coincide el celular: puede ser otra casa. Avisa, no pregunta', async () => {
    await cortado('ida')
    const form = abrir()
    // Ya se avisó de él ante otro cliente: por ese no se repetiría.
    expect(await insistir(form, OTRO, 'es otro')).toBeNull()
    expect(await enviar(abrir(), { ...OTRO, phone: X.phone })).toContain(DUDA)
  })
})

/**
 * Una noche al azar, siempre la misma por semilla: dos clientes, cortes, rechazos, sesiones vencidas, correcciones y envíos
 * que llegan tarde. La cajera contesta la verdad: «tu envío anterior» es el último de ese cliente que ella no vio entrar.
 * Ante un aviso mira Pedidos, y a veces deja uno esperando a que aparezca.
 *
 * - Un pedido puede quedar doble si insiste, pero nunca sin que el panel se lo haya dicho con esos mismos datos.
 * - Ninguno que ella espera se pierde porque otro salió con su clave. Si al compartirla el servidor no contestaba,
 *   puede pasar, y entonces el panel lo avisa después.
 *
 * - Nadie se queda atascado: insistiendo, el pedido sale o está en Pedidos.
 *
 * Con recargas y dos pestañas, los envíos llegan antes de 5 minutos, y del doble que sale sin que el servidor conteste por
 * los anteriores no se exige aviso: fuera de ahí no llega a todo (DA-33).
 */
it.each([
  [16, ''],
  [27, ''],
  [31, ''],
  [8, ', con recargas y dos pestañas'],
  [32, ', con recargas y dos pestañas'],
  [35, ', con recargas y dos pestañas'],
] as const)('al azar (semilla %i%s): ni dobles callados, ni pedidos perdidos, ni atascos', async (semilla, recargas) => {
  let azar = semilla
  /** Mulberry32. */
  const dado = () => {
    azar = (azar + 0x6d2b79f5) | 0
    let t = Math.imul(azar ^ (azar >>> 15), 1 | azar)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const uno = <T,>(lista: readonly T[]) => lista[Math.floor(dado() * lista.length)] as T
  /** Lo que quiso un cliente. Los montos no se repiten: dos pedidos nunca llevan los mismos datos. */
  type Intencion = { pedido: Pedido }
  type Salida = {
    quien: Intencion
    dicho: boolean
    rechazada: boolean
    /** Al salir, el servidor contestaba por los anteriores. */
    contestaba: boolean
    turno: number
    clave: string
    cuerpo: string
  }
  const salidas: Salida[] = []
  /** Los montos con los que ya se le avisó: con los mismos datos no se repite. */
  const dichos = new Set<string>()
  const duenoDe = (o: { clave: string; cuerpo: string }) =>
    salidas.find((s) => s.clave === o.clave && s.cuerpo === o.cuerpo)?.quien
  const suyos = (quien: Intencion) => red.ordenes.filter((o) => duenoDe(o) === quien)
  const todas: Intencion[] = []
  let abiertas: Intencion[] = []
  /** Los envíos que ella no vio entrar, en orden. */
  let sinVer: Intencion[] = []
  let ultima: Intencion | null = null
  let monto = 100
  let preguntas = 0
  let ultimoAviso = -1
  const atascos: string[] = []

  type Pestana = { panel: Panel; errores: typeof errores; form: Formulario | null }
  const cargar = async (): Promise<Pestana> => {
    vi.resetModules()
    return {
      errores: await import('@tindivo/api-client'),
      panel: await import('../use-create-order'),
      form: null,
    }
  }
  let aqui: Pestana = { panel, errores, form: null }
  let alla = recargas ? await cargar() : aqui
  const salioA = new Map<() => void, number>()

  for (let turno = 0; turno < 200; turno++) {
    for (const llega of red.enCamino) if (!salioA.has(llega)) salioA.set(llega, transcurrido)
    if (red.enCamino.length > 0 && dado() < 0.2) {
      red.enCamino.splice(Math.floor(dado() * red.enCamino.length), 1)[0]?.()
    }
    if (recargas) {
      for (const llega of [...red.enCamino]) {
        if (transcurrido - (salioA.get(llega) ?? 0) < 4 * MIN) continue
        red.enCamino.splice(red.enCamino.indexOf(llega), 1)
        llega()
      }
      if (dado() < 0.1) aqui = await cargar()
      if (dado() < 0.15) [aqui, alla] = [alla, aqui]
      panel = aqui.panel
      errores = aqui.errores
    }
    let esta = abiertas.length > 0 && dado() < 0.6 ? uno(abiertas) : null
    if (!esta) {
      esta = { pedido: { ...uno([X, OTRO]), amount: String(monto++) } }
      todas.push(esta)
      abiertas.push(esta)
    } else if (dado() < 0.6) esta.pedido = { ...esta.pedido, amount: String(monto++) }
    if (!aqui.form || dado() < (esta === ultima ? 0.5 : 0.7)) aqui.form = abrir()
    const { form } = aqui
    ultima = esta
    red.corte =
      dado() < 0.6 ? null : uno(['ida', 'vuelta', 'en camino', 'en camino', '422', '401'] as const)
    red.consulta = dado() < 0.8 ? 'normal' : uno(['sin señal', 'sesión vencida'] as const)

    const { name } = esta.pedido
    const anterior = sinVer.filter((i) => i.pedido.name === name).at(-1)
    let lee: string | null = null
    for (let toque = 0; toque < 6; toque++) {
      lee =
        lee === PREGUNTA
          ? await contestar(form, anterior === esta ? 'es el mismo' : 'es otro')
          : await enviar(form, esta.pedido)
      for (const s of red.salidas.slice(salidas.length)) {
        salidas.push({
          quien: esta,
          dicho: dichos.has(esta.pedido.amount),
          rechazada: lee?.includes(RECHAZO) === true || lee?.includes('Sesión vencida') === true,
          contestaba: red.consulta === 'normal',
          turno,
          ...s,
        })
        sinVer.push(esta)
      }
      // La sesión venció antes de enviarlo: ella no distingue si salió.
      if (lee?.includes('Sesión vencida') && sinVer.at(-1) !== esta) sinVer.push(esta)
      if (lee === PREGUNTA) preguntas++
      else if (lee?.includes(DUDA) || lee?.includes(REGISTRADO)) ultimoAviso = turno
      else break
      dichos.add(esta.pedido.amount)
      if (lee === PREGUNTA) continue
      // El aviso manda mirar Pedidos: los que están allí no los vuelve a escribir.
      const faltan = (i: Intencion) => suyos(i).length === 0
      abiertas = abiertas.filter(faltan)
      sinVer = sinVer.filter(faltan)
      if (!abiertas.includes(esta)) break
      if (toque === 5) atascos.push(esta.pedido.amount)
    }
    if (lee === null) {
      expect(suyos(esta).length).toBeGreaterThan(0)
      aqui.form = null
      sinVer = sinVer.filter((i) => i !== esta)
    }
    // Entró, o no sabe si entró y prefiere esperar a que aparezca.
    if (lee === null || (lee?.includes(CORTE) && dado() < 0.25)) {
      abiertas = abiertas.filter((i) => i !== esta)
    }
  }
  for (const llega of red.enCamino) llega()

  const callados = todas.flatMap((quien) =>
    suyos(quien)
      .map((o) => salidas.findIndex((s) => s.quien === quien && s.clave === o.clave))
      .sort((a, b) => a - b)
      .slice(1)
      .filter((i) => !salidas[i]?.dicho && (!recargas || salidas[i]?.contestaba)),
  )
  /** Con esa clave salieron pedidos distintos, y no fue a sabiendas: el servidor contestaba, o después no se avisó. */
  const seMezclo = (clave: string) => {
    const con = salidas.filter((s) => s.clave === clave)
    // Lo rechazado antes que nada no pudo entrar.
    const viajaron = con.slice(con.findIndex((s) => !s.rechazada))
    const otro = viajaron.find((s) => s.quien !== viajaron[0]?.quien)
    return otro !== undefined && (otro.contestaba || ultimoAviso <= (con.at(-1)?.turno ?? 0))
  }
  const perdidos = todas.filter(
    (quien) =>
      !abiertas.includes(quien) &&
      suyos(quien).length === 0 &&
      salidas.some((s) => s.quien === quien && !s.rechazada && seMezclo(s.clave)),
  )
  expect(preguntas).toBeGreaterThan(2)
  expect(atascos).toEqual([])
  expect(callados).toEqual([])
  expect(perdidos.map((i) => i.pedido.amount)).toEqual([])
})
