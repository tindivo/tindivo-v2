import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type Answer,
  dropExpiredAttempts,
  type Found,
  forgetAccount,
  type Next,
  type OrderServer,
  readAttempt,
  releaseAttempt,
  resumeOrder,
  sendOrder,
} from '../order-attempt'

const CLAVE = 'tindivo-pedido-pendiente'
const A = 'cuenta-a'
let disco: Map<string, string>

beforeEach(() => {
  disco = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disco.get(k) ?? null,
    setItem: (k: string, v: string) => void disco.set(k, v),
    removeItem: (k: string) => void disco.delete(k),
  })
})
afterEach(() => {
  forgetAccount(A)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Qué pasa con un envío. `tarde`: la petición sigue en camino y entra antes del envío siguiente. */
type Envio = 'llega' | 'se crea y se corta' | 'no llega' | 'tarde' | 'rechazo'
type Pregunta = 'contesta' | '404' | 'sin red'
interface Toque {
  bolsa: 'X' | 'Y'
  envio: Envio
  pregunta: Pregunta
  /** Se puede leer cómo va un pedido. */
  lectura: boolean
  /** Lo que había ya se entregó o se canceló. */
  termino: boolean
  /** La ubicación cambió: el mismo pedido sale con otro cuerpo. */
  movido: boolean
}
interface Pedido {
  id: string
  shortId: string
  bolsa: string
  cuerpo: string
  vivo: boolean
  visto: boolean
}

/**
 * La persona, su bolsa y un servidor que hace lo del real: la clave y el pedido se guardan juntos, repetir la clave con
 * lo mismo devuelve ese pedido y con otra cosa es un conflicto. Revisa las reglas a cada paso.
 */
function escenario() {
  const pedidos = new Map<string, Pedido>()
  const enCamino: (() => void)[] = []
  const salieron = new Map<string, Set<string>>()
  let gps = 0
  let ultimo = ''

  function crear(clave: string, bolsa: string, cuerpo: string): Pedido {
    if ([...pedidos.values()].some((p) => p.vivo && !p.visto)) {
      throw new Error('dos pedidos de una misma intención')
    }
    const id = `o${pedidos.size + 1}`
    const pedido = { id, shortId: id, bolsa, cuerpo, vivo: true, visto: false }
    pedidos.set(clave, pedido)
    return pedido
  }

  function servidor(t: Toque): OrderServer {
    const isClosed = async ({ id }: { id: string }) =>
      t.lectura ? ![...pedidos.values()].some((p) => p.id === id && p.vivo) : null
    return {
      isClosed,
      ask: async (clave): Promise<Found> => {
        if (t.pregunta === 'sin red') return { is: 'unreachable' }
        const order = pedidos.get(clave)
        if (t.pregunta === '404' || !order) return { is: 'no-record' }
        return { is: 'order', order, closed: await isClosed(order) }
      },
      post: async (clave): Promise<Answer> => {
        for (const llega of enCamino.splice(0)) llega()
        if (t.envio === 'rechazo') return { is: 'rejected', error: 'no' }
        const cuerpo = `${t.bolsa}${gps}`
        const previo = pedidos.get(clave)
        if (previo && previo.cuerpo !== cuerpo && t.envio === 'llega') return { is: 'conflict' }
        salieron.set(clave, (salieron.get(clave) ?? new Set()).add(t.bolsa))
        if (t.envio === 'no llega') return { is: 'lost' }
        if (t.envio === 'tarde') {
          enCamino.push(() => void (pedidos.has(clave) || crear(clave, t.bolsa, cuerpo)))
          return { is: 'lost' }
        }
        const order = previo ?? crear(clave, t.bolsa, cuerpo)
        return t.envio === 'llega' ? { is: 'created', order } : { is: 'lost' }
      },
    }
  }

  return {
    pedidos,
    /** `otro`: si le preguntan, dice que sí quiere otro. */
    async tocar(t: Toque, otro = false): Promise<Next> {
      if (t.movido || ultimo !== t.bolsa) gps += 1
      ultimo = t.bolsa
      if (t.termino) for (const p of pedidos.values()) p.vivo = false
      const s = servidor(t)
      let next = await resumeOrder(A, s)
      for (let vueltas = 0; next.do === 'send'; vueltas += 1) {
        if (vueltas > 2) throw new Error('no termina')
        next = await sendOrder(A, t.bolsa, s)
      }
      if (next.do === 'open') {
        const { id } = next.order
        const abierto = [...pedidos.values()].find((p) => p.id === id)
        if (!abierto) throw new Error('abre un pedido que no existe')
        if (next.bag !== abierto.bolsa) throw new Error('vacía otra bolsa')
        abierto.visto = true
      }
      if (next.do === 'orders') {
        const { key, bag } = next
        const suyo = pedidos.get(key)
        if (!suyo) throw new Error('manda a ver un pedido que no existe')
        if (bag !== null && bag !== suyo.bolsa) throw new Error('vacía otra bolsa')
        // Solo se pregunta cuando de verdad salieron dos bolsas distintas.
        if (bag === null && salieron.get(key)?.size === 1) throw new Error('pregunta de más')
        if (bag !== null || otro) {
          suyo.visto = true
          releaseAttempt(A, key)
        }
        if (bag === null && otro) return this.tocar(t)
      }
      return next
    },
  }
}

const cruzar = <T extends object>(dimensiones: { [K in keyof T]: T[K][] }): T[] =>
  (Object.keys(dimensiones) as (keyof T)[]).reduce<Partial<T>[]>(
    (hechos, k) => hechos.flatMap((h) => dimensiones[k].map((v) => ({ ...h, [k]: v }))),
    [{}],
  ) as T[]

/** Hace los toques y, cuando la red vuelve, uno más: siempre enseña un pedido. */
async function recorrer(toques: Toque[]) {
  for (const pregunta of ['contesta', '404'] as const) {
    disco.clear()
    const e = escenario()
    try {
      for (const t of toques) {
        await e.tocar(t)
        const { [A]: guardado } = JSON.parse(disco.get(CLAVE) ?? '{}')
        const campos = guardado && [guardado, ...guardado.sends].flatMap(Object.keys).sort()
        if (campos && [...new Set(campos)].join() !== 'at,bag,key,sends') {
          throw new Error('guarda algo más')
        }
      }
      const bolsa = toques.at(-1)?.bolsa ?? 'X'
      const resto = { lectura: true, termino: false, movido: true }
      const fin = await e.tocar({ bolsa, envio: 'llega', pregunta, ...resto }, true)
      if (fin.do !== 'open' && fin.do !== 'orders') throw new Error(`atascado: ${fin.do}`)
      if (disco.size > 0) throw new Error('queda guardado algo ya resuelto')
    } catch (err) {
      throw new Error(`${(err as Error).message}: ${pregunta} ${JSON.stringify(toques)}`)
    }
  }
}

const ENVIOS: Envio[] = ['llega', 'se crea y se corta', 'no llega', 'tarde', 'rechazo']
const PREGUNTAS: Pregunta[] = ['contesta', '404', 'sin red']

describe('en ningún orden hay dos pedidos, un atasco ni una bolsa ajena vaciada', () => {
  it('dos toques, con todo lo que puede pasar en cada uno', async () => {
    const toques = cruzar<Toque>({
      bolsa: ['X', 'Y'],
      envio: ENVIOS,
      pregunta: PREGUNTAS,
      lectura: [true, false],
      termino: [false, true],
      movido: [false, true],
    })
    const primeros = toques.filter(
      (t) => t.bolsa === 'X' && t.pregunta === 'contesta' && t.lectura && !t.termino && t.movido,
    )
    for (const uno of primeros) for (const dos of toques) await recorrer([uno, dos])
  })

  it('tres toques, con las bolsas, los cortes y la ruta', async () => {
    const toques = cruzar<Toque>({
      bolsa: ['X', 'Y'],
      envio: ENVIOS,
      pregunta: PREGUNTAS,
      lectura: [true],
      termino: [false],
      movido: [true],
    })
    const variantes = [{}, { lectura: false }, { termino: true }, { movido: false }]
    const primeros = toques.filter((t) => t.bolsa === 'X' && t.pregunta === 'contesta')
    for (const uno of primeros)
      for (const dos of toques)
        for (const tres of toques)
          for (const v of variantes) await recorrer([uno, dos, { ...tres, ...v }])
  })
})

describe('la tabla', () => {
  const PEDIDO = { id: 'o1', shortId: 'PEDIDO01' }
  const error = new Error('no')
  const pendiente = () => readAttempt(A)
  const server = (found: Found, answer: Answer, closed: boolean | null = false): OrderServer => ({
    ask: async () => found,
    post: async () => answer,
    isClosed: async () => closed,
  })
  const dejarPendiente = async (bag = 'X') => {
    await sendOrder(A, bag, server({ is: 'no-record' }, { is: 'lost' }))
    return pendiente()?.key
  }
  const orden = (closed: boolean | null): Found => ({ is: 'order', order: PEDIDO, closed })

  it.each<[string, Found, Next, 'sigue' | 'suelta']>([
    ['vivo', orden(false), { do: 'open', order: PEDIDO, bag: 'X' }, 'suelta'],
    ['terminado', orden(true), { do: 'send' }, 'suelta'],
    ['no se pudo leer cómo va', orden(null), { do: 'wait' }, 'sigue'],
    ['no consta, o 404 de la ruta', { is: 'no-record' }, { do: 'send' }, 'sigue'],
    ['sin red', { is: 'unreachable' }, { do: 'wait' }, 'sigue'],
  ])('al preguntar: %s', async (_n, found, next, clave) => {
    const key = await dejarPendiente()
    expect(await resumeOrder(A, server(found, { is: 'lost' }))).toEqual(next)
    expect(pendiente()?.key).toBe(clave === 'sigue' ? key : undefined)
  })

  type Sale = Next | { do: 'orders'; bag: string | null }
  it.each<[string, 'X' | 'Y', Answer, Found, boolean | null, Sale, 'sigue' | 'suelta']>([
    // Respuesta · bolsa · lo que diría al preguntar · ¿terminó?
    [
      '2xx, la misma',
      'X',
      { is: 'created', order: PEDIDO },
      { is: 'no-record' },
      false,
      { do: 'open', order: PEDIDO, bag: 'X' },
      'suelta',
    ],
    [
      '2xx, otra: el pedido es de esa',
      'Y',
      { is: 'created', order: PEDIDO },
      { is: 'no-record' },
      false,
      { do: 'open', order: PEDIDO, bag: 'Y' },
      'suelta',
    ],
    [
      '2xx, sin poder leer cómo va',
      'Y',
      { is: 'created', order: PEDIDO },
      { is: 'no-record' },
      null,
      { do: 'open', order: PEDIDO, bag: 'Y' },
      'suelta',
    ],
    [
      '2xx de uno que ya terminó',
      'X',
      { is: 'created', order: PEDIDO },
      { is: 'no-record' },
      true,
      { do: 'send' },
      'suelta',
    ],
    [
      '4xx',
      'Y',
      { is: 'rejected', error },
      { is: 'no-record' },
      false,
      { do: 'tell', error },
      'sigue',
    ],
    [
      'conflicto, vivo: se vacía la de antes',
      'Y',
      { is: 'conflict' },
      orden(false),
      false,
      { do: 'open', order: PEDIDO, bag: 'X' },
      'suelta',
    ],
    ['conflicto, terminado', 'Y', { is: 'conflict' }, orden(true), true, { do: 'send' }, 'suelta'],
    [
      'conflicto, sin poder leer cómo va',
      'Y',
      { is: 'conflict' },
      orden(null),
      null,
      { do: 'wait' },
      'sigue',
    ],
    [
      'conflicto y 404 de la ruta',
      'Y',
      { is: 'conflict' },
      { is: 'no-record' },
      false,
      { do: 'orders', bag: 'X' },
      'sigue',
    ],
    [
      'conflicto y sin red',
      'Y',
      { is: 'conflict' },
      { is: 'unreachable' },
      false,
      { do: 'wait' },
      'sigue',
    ],
    ['sin respuesta', 'X', { is: 'lost' }, { is: 'no-record' }, false, { do: 'wait' }, 'sigue'],
  ])('con X pendiente, al mandar: %s', async (_n, bag, answer, found, closed, next, clave) => {
    const key = await dejarPendiente()
    expect(await sendOrder(A, bag, server(found, answer, closed))).toMatchObject(next)
    expect(pendiente()?.key).toBe(clave === 'sigue' ? key : undefined)
    // Lo que no aclaró nada no borra cuál era la bolsa de antes.
    if (pendiente()) expect(new Set(pendiente()?.sends.map((s) => s.bag))).toEqual(new Set(['X']))
  })

  it('sin nada pendiente, un 4xx no deja nada', async () => {
    await sendOrder(A, 'X', server({ is: 'no-record' }, { is: 'rejected', error }))
    expect(disco.size).toBe(0)
  })

  it('un conflicto sin nada pendiente y sin poder averiguar: la clave se queda', async () => {
    const next = await sendOrder(A, 'X', server({ is: 'unreachable' }, { is: 'conflict' }))
    expect(next).toEqual({ do: 'wait' })
    const key = pendiente()?.key
    expect(await resumeOrder(A, server(orden(false), { is: 'lost' }))).toEqual({
      do: 'orders',
      key,
      bag: null,
    })
  })

  it('dos bolsas distintas sin respuesta: ni se abre ni se vacía, y sigue así hasta que la persona decide', async () => {
    const key = await dejarPendiente('X')
    await dejarPendiente('Y')
    for (let vez = 0; vez < 3; vez += 1) {
      const next = await resumeOrder(A, server(orden(false), { is: 'lost' }))
      expect(next).toEqual({ do: 'orders', key, bag: null })
    }
    releaseAttempt(A, key ?? '')
    expect(pendiente()).toBeNull()
  })

  it.each<[string, Answer]>([
    ['un conflicto', { is: 'conflict' }],
    ['un rechazo', { is: 'rejected', error }],
  ])('%s no alarga la media hora de lo pendiente', async (_n, answer) => {
    const empezo = Date.now()
    const reloj = vi.spyOn(Date, 'now')
    reloj.mockReturnValue(empezo)
    await dejarPendiente('X')
    // Desde otra pestaña, y desde la misma.
    vi.resetModules()
    const otra = await import('../order-attempt')
    reloj.mockReturnValue(empezo + 20 * 60_000)
    for (const m of [otra, { sendOrder, readAttempt }]) {
      await m.sendOrder(A, 'X', server({ is: 'no-record' }, answer))
      expect(m.readAttempt(A)).not.toBeNull()
    }
    reloj.mockReturnValue(empezo + 31 * 60_000)
    dropExpiredAttempts()
    expect(pendiente()).toBeNull()
    expect(otra.readAttempt(A)).toBeNull()
  })
})

describe('lo guardado', () => {
  const corte: OrderServer = {
    ask: async () => ({ is: 'no-record' }),
    post: async () => ({ is: 'lost' }),
    isClosed: async () => null,
  }

  it('se guarda antes de mandar: sirve si la página se cierra con la petición en camino', async () => {
    void sendOrder(A, 'X', { ...corte, post: () => new Promise(() => {}) })
    vi.resetModules()
    const otraPagina = await import('../order-attempt')
    expect(otraPagina.readAttempt(A)).toMatchObject({ sends: [{ bag: 'X' }] })
  })

  it('vence a la media hora, y al abrir la app se borra', async () => {
    await sendOrder(A, 'X', corte)
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(ahora + 29 * 60_000)
    dropExpiredAttempts()
    expect(readAttempt(A)).not.toBeNull()
    vi.spyOn(Date, 'now').mockReturnValue(ahora + 31 * 60_000)
    expect(readAttempt(A)).toBeNull()
    dropExpiredAttempts()
    expect(disco.size).toBe(0)
  })

  it('la media hora cuenta desde el último envío sin respuesta', async () => {
    const empezo = Date.now()
    const reloj = vi.spyOn(Date, 'now').mockReturnValue(empezo)
    await sendOrder(A, 'X', corte)
    reloj.mockReturnValue(empezo + 20 * 60_000)
    await sendOrder(A, 'X', corte)
    reloj.mockReturnValue(empezo + 40 * 60_000)
    expect(readAttempt(A)?.sends).toHaveLength(2)
    reloj.mockReturnValue(empezo + 51 * 60_000)
    expect(readAttempt(A)).toBeNull()
  })

  it('es de cada cuenta', async () => {
    await sendOrder(A, 'X', corte)
    await sendOrder('cuenta-b', 'X', corte)
    forgetAccount('cuenta-b')
    expect(readAttempt('cuenta-b')).toBeNull()
    expect(readAttempt(A)).not.toBeNull()
  })

  it.each([
    ['ilegible', '{'],
    ['nulo', 'null'],
    ['de otra forma', JSON.stringify({ [A]: { key: 3, at: 'ayer' } })],
    ['de una versión anterior', JSON.stringify({ [A]: { key: 'k', bag: 'X', at: Date.now() } })],
  ])('%s: como si no hubiera', (_n, valor) => {
    disco.set(CLAVE, valor)
    expect(readAttempt(A)).toBeNull()
  })

  it('el navegador no deja guardar: vale mientras la página siga abierta', async () => {
    const no = () => {
      throw new Error('bloqueado')
    }
    vi.stubGlobal('localStorage', { getItem: no, setItem: no, removeItem: no })
    await sendOrder(A, 'X', corte)
    const { key } = readAttempt(A) ?? {}
    await sendOrder(A, 'X', corte)
    expect(key).toBeDefined()
    expect(readAttempt(A)?.key).toBe(key)
    // Y se sabe de qué bolsa es.
    const order = { id: 'o1', shortId: 'PEDIDO01' }
    const ask = async (): Promise<Found> => ({ is: 'order', order, closed: false })
    expect(await resumeOrder(A, { ask })).toEqual({ do: 'open', order, bag: 'X' })
    expect(readAttempt(A)).toBeNull()
    // Si lo creó X y ahora se manda Y, el envío de Y se quita también de la memoria: se vacía X.
    await sendOrder(A, 'X', corte)
    const conflicto = { ...corte, ask, post: async (): Promise<Answer> => ({ is: 'conflict' }) }
    expect(await sendOrder(A, 'Y', conflicto)).toEqual({ do: 'open', order, bag: 'X' })
  })

  it('otra pestaña ya resolvió lo que mandó esta: se pregunta, no sale otro pedido sin avisar', async () => {
    await sendOrder(A, 'X', corte)
    const { key } = readAttempt(A) ?? {}
    localStorage.removeItem(CLAVE)
    const order = { id: 'o1', shortId: 'PEDIDO01' }
    const ask = async (): Promise<Found> => ({ is: 'order', order, closed: false })
    expect(await resumeOrder(A, { ask })).toEqual({ do: 'orders', key, bag: null })
  })
})
