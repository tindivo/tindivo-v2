import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type Answer,
  dropExpiredAttempts,
  type Found,
  forgetAttempt,
  type Next,
  type OrderServer,
  readAttempt,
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
  forgetAttempt(A)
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
  let llena = ''
  /** El último pedido que devolvió un 2xx. */
  let confirmado = ''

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
        salieron.set(clave, (salieron.get(clave) ?? new Set()).add(t.bolsa))
        if (t.envio === 'no llega') return { is: 'lost' }
        if (t.envio === 'tarde') {
          enCamino.push(() => void (pedidos.has(clave) || crear(clave, t.bolsa, cuerpo)))
          return { is: 'lost' }
        }
        const previo = pedidos.get(clave)
        if (previo && previo.cuerpo !== cuerpo) {
          return t.envio === 'llega' ? { is: 'conflict' } : { is: 'lost' }
        }
        const order = previo ?? crear(clave, t.bolsa, cuerpo)
        if (t.envio !== 'llega') return { is: 'lost' }
        confirmado = order.id
        return { is: 'created', order }
      },
    }
  }

  return {
    pedidos,
    async tocar(t: Toque): Promise<Next> {
      if (t.movido || ultimo !== t.bolsa) gps += 1
      ultimo = t.bolsa
      llena = t.bolsa
      if (t.termino) for (const p of pedidos.values()) p.vivo = false
      const s = servidor(t)
      let next = await resumeOrder(A, s)
      for (let vueltas = 0; next.do === 'send'; vueltas += 1) {
        if (vueltas > 2) throw new Error('no termina')
        next = await sendOrder(A, t.bolsa, s)
      }
      if (next.do === 'open') {
        const { id } = next.order
        const [clave, abierto] = [...pedidos].find(([, p]) => p.id === id) ?? []
        if (!clave || !abierto) throw new Error('abre un pedido que no existe')
        abierto.visto = true
        if (next.bag !== null && next.bag !== abierto.bolsa) throw new Error('vacía otra bolsa')
        if (next.bag === llena) llena = ''
        // Con dos bolsas sin respuesta en la misma clave no consta cuál entró, salvo que lo diga el servidor.
        const consta = confirmado === id || salieron.get(clave)?.size === 1
        if (consta && llena === abierto.bolsa) {
          throw new Error('la bolsa del pedido se queda llena')
        }
      }
      if (next.do === 'orders') {
        for (const p of pedidos.values()) p.visto = true
        if (pedidos.size === 0) throw new Error('manda a ver un pedido que no existe')
        forgetAttempt(A)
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
        if (guardado && Object.keys(guardado).sort().join() !== 'at,bag,key') {
          throw new Error('guarda algo más')
        }
      }
      const bolsa = toques.at(-1)?.bolsa ?? 'X'
      const resto = { lectura: true, termino: false, movido: true }
      const fin = await e.tocar({ bolsa, envio: 'llega', pregunta, ...resto })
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

  it.each<[string, 'X' | 'Y', Answer, Found, boolean | null, Next, 'sigue' | 'suelta']>([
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
      { do: 'orders' },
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
    expect(await sendOrder(A, bag, server(found, answer, closed))).toEqual(next)
    expect(pendiente()?.key).toBe(clave === 'sigue' ? key : undefined)
    // Lo que no aclaró nada no borra cuál era la bolsa de antes.
    if (pendiente()) expect(pendiente()?.bag).toBe('X')
  })

  it('sin nada pendiente, un 4xx no deja nada', async () => {
    await sendOrder(A, 'X', server({ is: 'no-record' }, { is: 'rejected', error }))
    expect(disco.size).toBe(0)
  })

  it('dos bolsas distintas sin respuesta: no se vacía ninguna', async () => {
    await dejarPendiente('X')
    await dejarPendiente('Y')
    const next = await resumeOrder(A, server(orden(false), { is: 'lost' }))
    expect(next).toEqual({ do: 'open', order: PEDIDO, bag: null })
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
    expect(otraPagina.readAttempt(A)).toMatchObject({ bag: 'X' })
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

  it('es de cada cuenta', async () => {
    await sendOrder(A, 'X', corte)
    await sendOrder('cuenta-b', 'X', corte)
    forgetAttempt('cuenta-b')
    expect(readAttempt('cuenta-b')).toBeNull()
    expect(readAttempt(A)).not.toBeNull()
  })

  it.each([
    ['ilegible', '{'],
    ['nulo', 'null'],
    ['de otra forma', JSON.stringify({ [A]: { key: 3, at: 'ayer' } })],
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
  })
})
