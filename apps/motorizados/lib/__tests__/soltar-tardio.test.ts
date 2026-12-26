// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-R2-3: un «soltar» que se quedó colgado no puede salir después de que el servidor ya registró que el motorizado sigue
 * con el pedido, ni entrar detrás de lo que se tocó después. Cada «pestaña» es una copia nueva de los módulos sobre el mismo `localStorage` (como `two-tabs.test.ts`).
 */

vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => {
        const espera = alLeerSesion
        alLeerSesion = null
        await espera
        return { data: { session: { user: { id: 'driver-a' }, access_token: 'tok-a' } } }
      },
    },
  }),
}))

/** Lo que llegó al servidor, en orden. Suelto el pedido, niega todo lo que no sea volver a tomarlo. */
const llegaron: string[] = []
let suelto = false
let estado = 'heading_to_restaurant'
/** Retiene la lectura del pedido, o la de la sesión, hasta que la prueba decide. */
let alLeerPedido: Promise<void> | null = null
let alLeerSesion: Promise<void> | null = null
function llego(action: string): number {
  llegaron.push(action)
  if (action === 'take') suelto = false
  else if (suelto) return 409
  if (action === 'release') suelto = true
  return 200
}
/** Las acciones que se quedan en el aire, sin llegar, hasta que la prueba decide. */
type Viaje = { llega: (status?: number) => void; cae: () => void }
let retenidas: Record<string, Viaje | null> = {}
let sinRed = false
const respuesta = (status: number) =>
  status < 400
    ? new Response('{"data":{}}')
    : new Response(
        JSON.stringify({ type: 'about:blank', title: 'x', status, code: 'x', detail: 'no' }),
        { status },
      )
vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
  if ((init.method ?? 'GET') === 'GET') {
    const order = { id: 'order-1', shortId: 'ABCD2345', status: estado }
    await alLeerPedido
    return new Response(JSON.stringify({ data: { order, isPreview: false } }))
  }
  const { action } = JSON.parse(String(init.body)) as { action: string }
  if (action in retenidas) {
    return new Promise<Response>((resolve, reject) => {
      retenidas[action] = {
        llega: (status) => {
          const deVerdad = llego(action)
          resolve(respuesta(status ?? deVerdad))
        },
        cae: () => reject(new TypeError('Failed to fetch')),
      }
    })
  }
  if (sinRed) throw new TypeError('Failed to fetch')
  return respuesta(llego(action))
})

/** Salta el reloj, y también el que mide los plazos. */
function pasan(ms: number) {
  const ahora = Date.now()
  const reloj = performance.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ahora + ms)
  vi.spyOn(performance, 'now').mockImplementation(() => reloj + ms)
}
const unRato = () => new Promise((r) => setTimeout(r, 250))

async function abrirPestana() {
  vi.resetModules()
  const { bindSessionOwner } = await import('../session-scope')
  bindSessionOwner('driver-a')
  const { postTransition, flushQueue } = await import('../transitions')
  const { peekAll } = await import('../offline-queue')
  const { listDiscardedDeliveries } = await import('../discarded-deliveries')
  /** Hace algo y deja en el aire la petición de `action`. */
  async function retener(action: string, hacer: () => Promise<unknown>) {
    retenidas[action] = null
    const fin = hacer()
    fin.catch(() => {})
    await vi.waitFor(() => expect(retenidas[action]).not.toBeNull())
    const viaje = retenidas[action] as Viaje | null
    delete retenidas[action]
    return { fin, llega: (s?: number) => viaje?.llega(s), cae: () => viaje?.cae() }
  }
  return {
    toca: (action: string, orderId = 'order-1') =>
      postTransition(orderId, action, {}, { shortId: 'ABCD2345' }),
    /** Toca y deja la petición en el aire. */
    deja: (action: string) =>
      retener(action, () => postTransition('order-1', action, {}, { shortId: 'ABCD2345' })),
    /** El «soltar» quedó guardado sin señal, y la cola ya lo está enviando. */
    async dejaDesdeLaCola() {
      sinRed = true
      await postTransition('order-1', 'release', {}, { shortId: 'ABCD2345' })
      sinRed = false
      return retener('release', flushQueue)
    },
    vaciar: flushQueue,
    cola: () => peekAll().map((i) => i.action),
    avisos: () => listDiscardedDeliveries().length,
  }
}

beforeEach(() => {
  localStorage.clear()
  llegaron.length = 0
  retenidas = {}
  sinRed = false
  suelto = false
  estado = 'heading_to_restaurant'
  alLeerPedido = null
  alLeerSesion = null
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe.each([
  ['directo, y «Llegué» en la misma pestaña', false, false],
  ['directo, y «Llegué» en otra pestaña', false, true],
  ['desde la cola, y «Llegué» en la misma pestaña', true, false],
  ['desde la cola, y «Llegué» en otra pestaña', true, true],
])('el «soltar» ya viaja %s', (_caso, cola, dos) => {
  /** «Llegué» tocado con el «soltar» en el aire: no sale nada mientras no se sepa. */
  async function losDos() {
    const a = await abrirPestana()
    const b = dos ? await abrirPestana() : a
    const soltar = await (cola ? a.dejaDesdeLaCola() : a.deja('release'))
    const llegue = b.toca('arrived')
    llegue.catch(() => {})
    await unRato()
    expect(llegaron).toEqual([])
    return { a, b, soltar, llegue }
  }

  it('el «soltar» entra: «Llegué» va detrás y se dice que no quedó', async () => {
    const { a, b, soltar, llegue } = await losDos()
    soltar.llega()
    await expect(llegue).rejects.toMatchObject({ status: 409 })
    await soltar.fin
    expect(llegaron).toEqual(['release', 'arrived'])
    expect([...a.cola(), ...b.cola()]).toEqual([])
  })

  it('el «soltar» se cae: sale «Llegué», y aquel se retira con su aviso', async () => {
    const { a, b, soltar, llegue } = await losDos()
    soltar.cae()
    expect(await llegue).toBe('ok')
    await soltar.fin
    await a.vaciar()
    await b.vaciar()
    expect(llegaron).toEqual(['arrived'])
    expect(a.cola()).toEqual([])
    expect(b.avisos()).toBe(0)
  })

  it('no se sabe nada en 20 s: «Llegué» sale igual, y si el «soltar» falla después ya no se reenvía', async () => {
    const { a, b, soltar, llegue } = await losDos()
    pasan(19_000)
    await unRato()
    expect(llegaron).toEqual([])
    vi.restoreAllMocks()
    pasan(20_500)
    expect(await llegue).toBe('ok')
    soltar.cae()
    await soltar.fin.catch(() => {})
    await a.vaciar()
    await b.vaciar()
    expect(llegaron).toEqual(['arrived'])
    expect(a.cola()).toEqual([])
  })
})

it('entregar tampoco espera más de 20 s al «soltar», y lo que tocó queda guardado si no hay red', async () => {
  const a = await abrirPestana()
  await a.deja('release')
  sinRed = true
  const entrega = a.toca('deliver')
  await unRato()
  pasan(20_500)
  expect(await entrega).toBe('queued')
  expect(a.cola()).toEqual(['deliver'])
})

it.each([
  0, 30, 60, 90, 120,
])('«Llegué» y «Ya recogí» esperan al mismo «soltar», que se cae: salen como se tocaron (%i ms)', async (ms) => {
  const a = await abrirPestana()
  const b = await abrirPestana()
  const soltar = await a.deja('release')
  const llegue = a.toca('arrived')
  await new Promise((r) => setTimeout(r, 160))
  const recogi = b.toca('pickup')
  await new Promise((r) => setTimeout(r, ms))
  soltar.cae()
  expect(await Promise.all([llegue, recogi])).toEqual(['ok', 'ok'])
  expect(llegaron).toEqual(['arrived', 'pickup'])
})

it('detrás de un «soltar» que no contesta, cada acción espera 20 s desde su propio toque: ni en cadena ni entre sí', async () => {
  const a = await abrirPestana()
  await a.deja('release')
  const hora = Date.now()
  const reloj = performance.now()
  const alSegundo = (seg: number) => {
    vi.spyOn(Date, 'now').mockImplementation(() => hora + seg * 1000)
    vi.spyOn(performance, 'now').mockImplementation(() => reloj + seg * 1000)
  }
  const llegue = a.toca('arrived')
  await unRato()
  alSegundo(12)
  const recogi = a.toca('pickup')
  await unRato()
  expect(llegaron).toEqual([])
  alSegundo(20.5)
  expect(await llegue).toBe('ok')
  await unRato()
  expect(llegaron).toEqual(['arrived'])
  alSegundo(32.5)
  expect(await recogi).toBe('ok')
  expect(llegaron).toEqual(['arrived', 'pickup'])
})

it('la cola cede el turno a «Llegué» sin dejar apuntado su «soltar»: lo siguiente no espera a nadie', async () => {
  const a = await abrirPestana()
  sinRed = true
  await a.toca('release')
  sinRed = false
  const llegue = await a.deja('arrived')
  await a.vaciar()
  llegue.llega(422)
  await expect(llegue.fin).rejects.toThrow()
  const inicio = performance.now()
  expect(await a.toca('arrived')).toBe('ok')
  expect(performance.now() - inicio).toBeLessThan(1_000)
})

it('un «soltar» en viaje de otro pedido no hace esperar (control)', async () => {
  const a = await abrirPestana()
  await a.deja('release')
  expect(await a.toca('arrived', 'order-2')).toBe('ok')
})

describe.each([
  ['en la misma pestaña', false],
  ['desde otra pestaña', true],
])('el «soltar» aún no salió y se toca «Llegué» %s', (_caso, dos) => {
  async function pestanas() {
    const a = await abrirPestana()
    return { a, b: dos ? await abrirPestana() : a }
  }

  it('estaba leyendo la sesión: ya no sale, no se guarda y se dice que falló', async () => {
    const { a, b } = await pestanas()
    let seguir: () => void = () => {}
    alLeerSesion = new Promise((r) => {
      seguir = r
    })
    const soltar = a.toca('release')
    soltar.catch(() => {})
    const llegue = b.toca('arrived')
    await unRato()
    seguir()
    await expect(soltar).rejects.toThrow()
    expect(await llegue).toBe('ok')
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toBe(0)
  })

  it.each([
    ['ya se confirmó', false, 'ok', ['arrived']],
    ['quedó guardado sin señal', true, 'queued', []],
  ])('seguía leyendo la sesión pasados los 20 s, y «Llegué» %s: ya no sale', async (_c, corte, resultado, antes) => {
    const { a, b } = await pestanas()
    let seguir: () => void = () => {}
    alLeerSesion = new Promise((r) => {
      seguir = r
    })
    const soltar = a.toca('release')
    soltar.catch(() => {})
    sinRed = corte
    const llegue = b.toca('arrived')
    await unRato()
    pasan(20_500)
    expect(await llegue).toBe(resultado)
    sinRed = false
    seguir()
    await expect(soltar).rejects.toThrow()
    expect(llegaron).toEqual(antes)
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })

  it('su pestaña se congeló y «Llegué» sale desde la cola: al despertar, tampoco sale', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    pasan(46_000)
    sinRed = true
    expect(await b.toca('arrived')).toBe('queued')
    sinRed = false
    await b.vaciar()
    expect(llegaron).toEqual(['arrived'])
    soltar.cae()
    await expect(soltar.fin).rejects.toThrow()
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })

  it('el reloj del teléfono se atrasa entre los dos toques: manda lo que se tocó después', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora - 5 * 60_000)
    expect(await b.toca('arrived')).toBe('ok')
    soltar.cae()
    await expect(soltar.fin).rejects.toThrow()
    await a.vaciar()
    expect(llegaron).toEqual(['arrived'])
  })

  it('el servidor niega «Llegué»: el «soltar» sigue en pie y sale (control)', async () => {
    const { a, b } = await pestanas()
    const soltar = await a.deja('release')
    retenidas.arrived = null
    const llegue = b.toca('arrived')
    llegue.catch(() => {})
    soltar.cae()
    expect(await soltar.fin).toBe('queued')
    await vi.waitFor(() => expect(retenidas.arrived).not.toBeNull())
    // Mientras «Llegué» viaja, lo guardado espera.
    await a.vaciar()
    expect(llegaron).toEqual([])
    ;(retenidas.arrived as Viaje | null)?.llega(422)
    delete retenidas.arrived
    await expect(llegue).rejects.toThrow()
    await a.vaciar()
    expect(llegaron).toEqual(['arrived', 'release'])
  })
})

it('se tocó «Llegué» y DESPUÉS «soltar»: el «soltar» sale (control)', async () => {
  const a = await abrirPestana()
  await a.toca('arrived')
  sinRed = true
  await a.toca('release')
  sinRed = false
  await a.vaciar()
  expect(llegaron).toEqual(['arrived', 'release'])
})

it('la pestaña murió con «Llegué» en el aire: el «soltar» guardado espera como mucho 45 s', async () => {
  const a = await abrirPestana()
  sinRed = true
  await a.toca('release')
  sinRed = false
  await a.deja('arrived')
  const b = await abrirPestana()
  await b.vaciar()
  expect(llegaron).toEqual([])
  const ahora = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ahora + 46_000)
  await b.vaciar()
  expect(llegaron).toEqual(['release'])
})

it('recojo colgado y entrega ya guardada: la entrega no sale antes que su recojo', async () => {
  const a = await abrirPestana()
  const recojo = await a.deja('pickup')
  sinRed = true
  // La entrega espera sus 20 s, tampoco sale y se guarda.
  const entrega = a.toca('deliver')
  await unRato()
  pasan(20_500)
  expect(await entrega).toBe('queued')
  sinRed = false
  await a.vaciar()
  expect(llegaron).toEqual([])
  recojo.cae()
  expect(await recojo.fin).toBe('queued')
  await a.vaciar()
  expect(llegaron).toEqual(['pickup', 'deliver'])
})

it.each([
  ['ya guardado', false],
  ['aún colgado', true],
])('«Llegué» %s, suelta el pedido y lo vuelve a tomar: el de antes no sale', async (_caso, colgado) => {
  const a = await abrirPestana()
  const llegue = await a.deja('arrived')
  if (!colgado) {
    llegue.cae()
    await llegue.fin
  }
  expect(await a.toca('release')).toBe('ok')
  // «Tomar» espera sus 20 s a lo colgado.
  const tomar = a.toca('take')
  if (colgado) {
    await unRato()
    pasan(20_500)
  }
  expect(await tomar).toBe('ok')
  if (colgado) {
    llegue.cae()
    await expect(llegue.fin).rejects.toThrow()
  }
  await a.vaciar()
  expect(llegaron).toEqual(['release', 'take'])
  expect(a.cola()).toEqual([])
})

it('una entrega guardada nunca se retira por lo que se hizo después', async () => {
  const a = await abrirPestana()
  sinRed = true
  await a.toca('deliver')
  sinRed = false
  await a.toca('release')
  expect(a.cola()).toEqual(['deliver'])
  await a.vaciar()
  expect(llegaron).toEqual(['release', 'deliver'])
})

/** Un «soltar» guardado hace más de 10 minutos: no se envía, se pregunta cómo está el pedido. */
async function conUnSoltarCaducado(
  antes?: (a: Awaited<ReturnType<typeof abrirPestana>>) => unknown,
) {
  const a = await abrirPestana()
  const previo = await antes?.(a)
  sinRed = true
  await a.toca('release')
  sinRed = false
  pasan(11 * 60_000)
  return { a, previo }
}

it('se pregunta por un «soltar» caducado y, mientras contestan, se toca «Llegué»: ni sale ni avisa', async () => {
  const { a } = await conUnSoltarCaducado()
  let contestar: () => void = () => {}
  alLeerPedido = new Promise((r) => {
    contestar = r
  })
  const vaciado = a.vaciar()
  await unRato()
  expect(await a.toca('arrived')).toBe('ok')
  contestar()
  await vaciado
  expect(llegaron).toEqual(['arrived'])
  expect(a.cola()).toEqual([])
  expect(a.avisos()).toBe(0)
})

it('un «soltar» que no se envió no cuenta como hecho: lo que se tocó antes sigue en pie', async () => {
  const { a, previo } = await conUnSoltarCaducado((p) => p.deja('arrived'))
  // Ya lo recogió: no hay nada que soltar, y se retira sin aviso.
  estado = 'picked_up'
  await a.vaciar()
  expect(a.cola()).toEqual([])
  const llegue = previo as { fin: Promise<string>; cae: () => void }
  llegue.cae()
  expect(await llegue.fin).toBe('queued')
})

it('«Llegué» repetido que el servidor ya tenía cuenta como hecho: el «soltar» colgado de antes no se guarda', async () => {
  const a = await abrirPestana()
  const soltar = await a.deja('release')
  pasan(46_000)
  sinRed = true
  await a.toca('arrived')
  sinRed = false
  // La primera vez llegó y se perdió la respuesta: al repetirlo, el servidor lo niega y el pedido ya está así.
  estado = 'waiting_at_restaurant'
  retenidas.arrived = null
  const vaciado = a.vaciar()
  await vi.waitFor(() => expect(retenidas.arrived).not.toBeNull())
  ;(retenidas.arrived as Viaje | null)?.llega(409)
  delete retenidas.arrived
  await vaciado
  expect(a.cola()).toEqual([])
  soltar.cae()
  await expect(soltar.fin).rejects.toThrow('Failed to fetch')
  expect(a.cola()).toEqual([])
})

it.each([
  ['guardado por la versión anterior, sin hora de toque: sale', false, ['pickup']],
  ['guardado por esta, con su hora: ya es otro viaje, no sale', true, []],
])('recojo con el reloj atrasado y el pedido vuelto a tomar, %s', async (_c, conHora, esperado) => {
  const a = await abrirPestana()
  await a.toca('release')
  await a.toca('take')
  llegaron.length = 0
  const ts = Date.now() - 60 * 60_000
  const guardado = {
    key: 'k',
    orderId: 'order-1',
    action: 'pickup',
    params: {},
    ts,
    ownerId: 'driver-a',
    ...(conHora ? { touchedAt: ts } : { legacy: true }),
  }
  localStorage.setItem('tindivo.drv.outbox.v2:k', JSON.stringify(guardado))
  await a.vaciar()
  expect(llegaron).toEqual(esperado)
  expect(a.cola()).toEqual([])
})
