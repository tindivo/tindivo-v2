import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Answer, Found, Next, OrderServer, PlacedOrder } from '../order-attempt'

/**
 * Dos pestañas de la misma cuenta, con todo lo que se puede cruzar: cada petición llega, se pierde a la ida o a la vuelta,
 * o llega tarde, en cualquier orden con las de la otra; y entretanto se cambia la bolsa, se recarga (o se sale y se
 * vuelve a entrar) o termina un pedido. Sale de una semilla, así que un fallo se repite.
 */
type Modulo = typeof import('../order-attempt')
const CUENTA = 'cuenta-a'
const CLAVE = 'tindivo-pedido-pendiente'
const RECORRIDOS = 6000
const PASOS = 45

let disco: Map<string, string>
let copias: Modulo[]

beforeEach(async () => {
  disco = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disco.get(k) ?? null,
    setItem: (k: string, v: string) => void disco.set(k, v),
    removeItem: (k: string) => void disco.delete(k),
  })
  copias = []
  for (let i = 0; i < 12; i += 1) {
    vi.resetModules()
    copias.push(await import('../order-attempt'))
  }
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** mulberry32. */
function azar(semilla: number) {
  let s = semilla
  const numero = () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    pasa: (p: number) => numero() < p,
    uno: <T>(de: readonly T[]): T => de[Math.floor(numero() * de.length)] as T,
  }
}

interface Pedido extends PlacedOrder {
  clave: string
  bolsa: string
  cuerpo: string
  vivo: boolean
  /** La persona lo vio, o dijo que quiere otro. */
  visto: boolean
}
interface Pestana {
  modulo: Modulo
  bolsa: string
  /** Lo que está esperando. Al recargar se cambia y la respuesta ya no llega a nadie. */
  espera: Peticion | null
  ocupada: boolean
}
interface Peticion {
  /** Lo que hace el servidor. */
  procesa: () => unknown
  /** Lo que se ve si se corta. */
  corte: unknown
  hecha: boolean
  respuesta: unknown
  entrega: (valor: unknown) => void
}

async function recorrer(semilla: number): Promise<string> {
  const { pasa, uno } = azar(semilla)
  const conRuta = pasa(0.6)
  const pedidos: Pedido[] = []
  /** Lo que el navegador dio por perdido y todavía puede llegar al servidor. */
  const tardias: Peticion[] = []
  let reloj = 1_000_000
  let gps = 0
  let sinFallos = false
  let libres = 0
  vi.spyOn(Date, 'now').mockImplementation(() => reloj)

  const copia = (): Modulo => {
    const m = copias[libres % copias.length] as Modulo
    libres += 1
    return m
  }
  const pestanas: Pestana[] = [0, 1].map(() => ({
    modulo: copia(),
    bolsa: 'X',
    espera: null,
    ocupada: false,
  }))

  const pide = <T>(p: Pestana, procesa: () => T, corte: unknown = null): Promise<T> =>
    new Promise((entrega) => {
      p.espera = {
        procesa,
        corte,
        hecha: false,
        respuesta: null,
        entrega: entrega as (valor: unknown) => void,
      }
    })

  function crear(clave: string, bolsa: string, cuerpo: string): Pedido {
    if (pedidos.some((p) => p.vivo && !p.visto)) throw new Error('dos pedidos de una intención')
    const id = `o${pedidos.length + 1}`
    const pedido = { id, shortId: id, clave, bolsa, cuerpo, vivo: true, visto: false }
    pedidos.push(pedido)
    return pedido
  }

  function servidor(p: Pestana, bolsa: string): OrderServer {
    const cuerpo = `${bolsa}${gps}`
    const lee = (id: string) => !pedidos.some((o) => o.id === id && o.vivo)
    return {
      isClosed: ({ id }) => pide<boolean | null>(p, () => lee(id)),
      ask: (clave) =>
        pide<Found>(
          p,
          () => {
            const order = pedidos.find((o) => o.clave === clave)
            if (!conRuta || !order) return { is: 'no-record' }
            return {
              is: 'order',
              order,
              closed: !sinFallos && pasa(0.1) ? null : lee(order.id),
            }
          },
          { is: 'unreachable' },
        ),
      post: (clave) =>
        pide<Answer>(
          p,
          () => {
            const previo = pedidos.find((o) => o.clave === clave)
            if (!previo && !sinFallos && pasa(0.2)) return { is: 'rejected', error: 'no' }
            if (previo && previo.cuerpo !== cuerpo) return { is: 'conflict' }
            return { is: 'created', order: previo ?? crear(clave, bolsa, cuerpo) }
          },
          { is: 'lost' },
        ),
    }
  }

  async function tocar(p: Pestana, otroSiPregunta: boolean): Promise<Next['do']> {
    const { modulo, bolsa } = p
    const s = servidor(p, bolsa)
    let next = await modulo.resumeOrder(CUENTA, s)
    for (let vueltas = 0; next.do === 'send'; vueltas += 1) {
      if (vueltas > 5) throw new Error('no termina')
      // El GPS y la cotización.
      await pide(p, () => null)
      next = await modulo.sendOrder(CUENTA, bolsa, s)
    }
    if (next.do === 'open') {
      const { order, bag } = next
      const abierto = pedidos.find((o) => o.id === order.id)
      if (!abierto) throw new Error('abre un pedido que no existe')
      if (bag !== abierto.bolsa) throw new Error('vacía otra bolsa')
      abierto.visto = true
    }
    if (next.do === 'orders') {
      const { key, bag } = next
      const suyo = pedidos.find((o) => o.clave === key)
      if (!suyo) throw new Error('manda a ver un pedido que no existe')
      if (bag !== null && bag !== suyo.bolsa) throw new Error('vacía otra bolsa')
      if (bag !== null || otroSiPregunta) {
        suyo.visto = true
        modulo.releaseAttempt(CUENTA, key)
      }
      if (bag === null && otroSiPregunta) return tocar(p, true)
    }
    return next.do
  }

  const fallos: Error[] = []
  const fines: string[] = []
  const asienta = async () => {
    for (let i = 0; i < 8; i += 1) await null
    if (fallos[0]) throw fallos[0]
  }
  function empieza(p: Pestana, otro: boolean) {
    p.ocupada = true
    const { modulo } = p
    tocar(p, otro).then(
      (fin) => {
        fines.push(fin)
        if (p.modulo === modulo) p.ocupada = false
      },
      (e: Error) => fallos.push(e),
    )
  }
  function avanza(p: Pestana, como: 'llega' | 'vuelve' | 'se corta') {
    const peticion = p.espera
    if (!peticion) return
    if (!peticion.hecha && como !== 'se corta') {
      peticion.respuesta = peticion.procesa()
      peticion.hecha = true
      if (como === 'llega') return
    }
    p.espera = null
    if (!peticion.hecha && peticion.corte) tardias.push(peticion)
    peticion.entrega(como === 'vuelve' || !peticion.corte ? peticion.respuesta : peticion.corte)
  }

  for (let paso = 0; paso < PASOS; paso += 1) {
    if (pasa(0.5)) reloj += 1000
    const p = uno(pestanas)
    if (pasa(0.06)) {
      // Recarga con lo que haya en camino.
      if (p.espera && !p.espera.hecha) tardias.push(p.espera)
      Object.assign(p, { modulo: copia(), espera: null, ocupada: false })
    } else if (pasa(0.05)) {
      for (const o of pedidos) o.vivo = false
    } else if (tardias.length && pasa(0.15)) {
      tardias.splice(Math.floor(tardias.length / 2), 1)[0]?.procesa()
    } else if (!p.ocupada) {
      if (pasa(0.5)) gps += 1
      p.bolsa = uno(['X', 'X', 'Y'])
      empieza(p, pasa(0.3))
    } else {
      avanza(p, uno(['llega', 'vuelve', 'vuelve', 'vuelve', 'se corta']))
    }
    await asienta()
  }

  // Vuelve la red: todo llega, y un toque más en cada pestaña enseña un pedido.
  sinFallos = true
  for (const t of tardias.splice(0)) t.procesa()
  for (const p of pestanas) {
    while (p.ocupada) {
      avanza(p, 'vuelve')
      await asienta()
    }
  }
  for (const p of pestanas) {
    empieza(p, true)
    while (p.ocupada) {
      avanza(p, 'vuelve')
      await asienta()
    }
    if (!['open', 'orders'].includes(fines.at(-1) ?? ''))
      throw new Error(`atascada: ${fines.at(-1)}`)
  }
  if (pedidos.some((o) => o.vivo && !o.visto)) throw new Error('un pedido que nadie vio')
  if (disco.has(CLAVE)) throw new Error('queda guardado algo ya resuelto')
  for (const m of copias) m.forgetAccount(CUENTA)
  return fines.join()
}

it('en ningún orden hay dos pedidos de una intención, un atasco ni una bolsa ajena vaciada', async () => {
  const vistos = new Set<string>()
  for (let semilla = 1; semilla <= RECORRIDOS; semilla += 1) {
    disco.clear()
    try {
      for (const fin of (await recorrer(semilla)).split(',')) vistos.add(fin)
    } catch (e) {
      throw new Error(`semilla ${semilla}: ${(e as Error).message}`)
    }
  }
  // Se llegó a todo lo que puede pasar.
  expect([...vistos].sort()).toEqual(['open', 'orders', 'tell', 'wait'])
})
