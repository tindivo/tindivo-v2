// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * K2 y CAX-D-004: una entrega (o un «no apareció») no se pierde si se cierra la app o entra otra cuenta mientras espera
 * a una acción anterior o mientras viaja, y no se envía dos veces. Cada «pestaña» es una copia nueva de los módulos sobre el mismo
 * `localStorage`; la sesión es del teléfono, como en la realidad.
 */

let cuenta: string | null = 'driver-a'
let alLeerSesion: Promise<void> | null = null
vi.mock('../supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => {
        await alLeerSesion
        const session = cuenta && { user: { id: cuenta }, access_token: `tok-${cuenta}` }
        return { data: { session: session || null } }
      },
    },
  }),
}))

type Envio = { action: string; auth: string | null; key: string | null; body: unknown }
/** Lo que llegó al servidor, en orden. */
const llegaron: Envio[] = []
const acciones = () => llegaron.map((e) => e.action)
let sinRed = false
/** El estado con que contesta a cada acción; sin nada, 200. */
let contesta: Record<string, number> = {}
type Viaje = { llega: () => void; cae: () => void }
let retenidas: Record<string, Viaje | null> = {}
const PEDIDO = { id: 'order-1', shortId: 'ABCD2345', status: 'picked_up' }
/** Cómo está el pedido cuando se pregunta por él; `caido`: el servidor no contesta a eso. */
let pedido: Record<string, unknown> | 'caido' | 'sin red' = PEDIDO
vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
  const h = new Headers(init.headers)
  if ((init.method ?? 'GET') === 'GET') {
    // El pedido es de A: a los demás, 404.
    if (h.get('authorization') !== 'Bearer tok-driver-a') {
      const problema = { type: 'about:blank', title: 'x', status: 404, code: 'not_found' }
      return new Response(JSON.stringify(problema), { status: 404 })
    }
    if (pedido === 'sin red') throw new TypeError('Failed to fetch')
    if (pedido === 'caido') {
      const problema = { type: 'about:blank', title: 'x', status: 503, code: 'x' }
      return new Response(JSON.stringify(problema), { status: 503 })
    }
    return new Response(JSON.stringify({ data: { order: pedido, isPreview: false } }))
  }
  const body = JSON.parse(String(init.body)) as { action: string }
  const { action } = body
  const llega = () => {
    llegaron.push({ action, auth: h.get('authorization'), key: h.get('idempotency-key'), body })
    const status = contesta[action] ?? 200
    if (status === 200) return new Response('{"data":{}}')
    const problema = { type: 'about:blank', title: 'x', status, code: 'x', detail: 'No se puede' }
    return new Response(JSON.stringify(problema), { status })
  }
  if (action in retenidas) {
    return new Promise<Response>((resolve, reject) => {
      retenidas[action] = {
        llega: () => resolve(llega()),
        cae: () => reject(new TypeError('Failed to fetch')),
      }
    })
  }
  if (sinRed) throw new TypeError('Failed to fetch')
  return llega()
})

const PAGO = { paymentReal: 'paid_cash', cashAmount: 43.5 }
const ENTREGA = expect.objectContaining({
  action: 'deliver',
  auth: 'Bearer tok-driver-a',
  body: { action: 'deliver', ...PAGO },
})
const unRato = () => new Promise((r) => setTimeout(r, 250))
/** Salta `Date` y, si `plazos`, también el reloj que mide las esperas. */
function pasan(ms: number, plazos = true) {
  const ahora = Date.now()
  const reloj = performance.now()
  vi.spyOn(Date, 'now').mockImplementation(() => ahora + ms)
  if (plazos) vi.spyOn(performance, 'now').mockImplementation(() => reloj + ms)
}

const pestanas: Array<(id: string | null) => void> = []
/** La cuenta cambia en el teléfono: lo ven todas las pestañas abiertas. */
function entra(id: string | null) {
  cuenta = id
  for (const enlaza of pestanas) enlaza(id)
}
/** Con `sinDueno`, la pestaña aún no sabe de quién es la sesión (acaba de arrancar). */
async function abrirPestana({ sinDueno = false } = {}) {
  vi.resetModules()
  const { bindSessionOwner } = await import('../session-scope')
  if (!sinDueno) bindSessionOwner(cuenta)
  pestanas.push(bindSessionOwner)
  const { postTransition, flushQueue } = await import('../transitions')
  const { peekAll, queueSize, getOptimistic, legacyNeedsNotice } = await import('../offline-queue')
  const { listDiscardedDeliveries } = await import('../discarded-deliveries')
  const toca = (action: string) =>
    postTransition('order-1', action, action === 'deliver' ? PAGO : {}, { shortId: 'ABCD2345' })
  return {
    toca,
    /** Toca y deja la petición en el aire. */
    async deja(action: string) {
      retenidas[action] = null
      const fin = toca(action)
      fin.catch(() => {})
      await vi.waitFor(() => expect(retenidas[action]).not.toBeNull())
      const viaje = retenidas[action] as Viaje | null
      delete retenidas[action]
      return { fin, llega: () => viaje?.llega(), cae: () => viaje?.cae() }
    },
    vaciar: flushQueue,
    cola: () => peekAll(),
    pendientes: queueSize,
    pintado: () => getOptimistic()['order-1'],
    avisos: () => listDiscardedDeliveries(),
    avisaDeLoHeredado: () => legacyNeedsNotice('driver-a'),
  }
}
type Pestana = Awaited<ReturnType<typeof abrirPestana>>

/** «Ya recogí» en el aire y la entrega tocada detrás, esperándolo. */
async function enEspera(a: Pestana, accion = 'deliver') {
  const recojo = await a.deja('pickup')
  const entrega = a.toca(accion)
  entrega.catch(() => {})
  await unRato()
  expect(llegaron).toEqual([])
  return { recojo, entrega }
}

beforeEach(() => {
  localStorage.clear()
  pestanas.length = 0
  llegaron.length = 0
  retenidas = {}
  contesta = {}
  pedido = PEDIDO
  sinRed = false
  cuenta = 'driver-a'
  alLeerSesion = null
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('entra otra cuenta mientras espera', () => {
  it.each([
    ['deliver', 'driver-b'],
    ['no_show', 'driver-b'],
    ['deliver', null],
  ])('«%s», y entra %s: queda guardada de quien la tocó, la otra no la envía ni la ve, y sale una vez al volver', async (accion, otra) => {
    const a = await abrirPestana()
    const { recojo, entrega } = await enEspera(a, accion)
    const guardada = a.cola().find((i) => i.action === accion)
    expect(guardada).toMatchObject({ ownerId: 'driver-a', shortId: 'ABCD2345' })
    entra(otra)
    recojo.llega()
    expect(await entrega).toBe('stale')

    await a.vaciar()
    expect(acciones()).toEqual(['pickup'])
    expect([a.pendientes(), a.pintado(), a.avisos()]).toEqual([0, undefined, []])
    // La misma clave, el mismo sitio y la misma hora de cuando se tocó.
    expect(a.cola()).toEqual([guardada])

    entra('driver-a')
    expect(a.pendientes()).toBe(1)
    await a.vaciar()
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', accion])
    expect(llegaron[1]).toMatchObject({ auth: 'Bearer tok-driver-a', key: guardada?.key })
    expect(a.cola()).toEqual([])
  })

  it('A → B → A antes de que acabe la espera: no se pierde ni sale dos veces', async () => {
    const a = await abrirPestana()
    const { recojo, entrega } = await enEspera(a)
    entra('driver-b')
    entra('driver-a')
    // Aún la lleva la espera: la cola no se adelanta.
    await a.vaciar()
    expect(llegaron).toEqual([])
    recojo.llega()
    expect(await entrega).toBe('stale')
    await a.vaciar()
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', 'deliver'])
    expect(llegaron[1]).toEqual(ENTREGA)
    expect(a.cola()).toEqual([])
  })

  it('sin nada delante, la cuenta cambia mientras se lee la sesión: también queda guardada', async () => {
    const a = await abrirPestana()
    let seguir: () => void = () => {}
    alLeerSesion = new Promise((r) => {
      seguir = r
    })
    const entrega = a.toca('deliver')
    entra('driver-b')
    seguir()
    expect(await entrega).toBe('stale')
    expect(llegaron).toEqual([])
    expect(a.cola()).toEqual([
      expect.objectContaining({ action: 'deliver', ownerId: 'driver-a', params: PAGO }),
    ])
  })

  it('el teléfono no puede guardarla: queda el aviso, de quien la tocó, y la otra cuenta no lo ve', async () => {
    const a = await abrirPestana()
    const recojo = await a.deja('pickup')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const entrega = a.toca('deliver')
    await unRato()
    entra('driver-b')
    recojo.llega()
    expect(await entrega).toBe('stale')
    expect(a.avisos()).toEqual([])
    entra('driver-a')
    expect(a.avisos()).toEqual([
      expect.objectContaining({ orderId: 'order-1', ownerId: 'driver-a', unsaved: true }),
    ])
    expect(acciones()).toEqual(['pickup'])
  })

  it.each([
    'arrived',
    'pickup',
  ])('«%s» sigue como antes: no se guarda (control)', async (accion) => {
    const a = await abrirPestana()
    const soltar = await a.deja('release')
    const toque = a.toca(accion)
    await unRato()
    entra('driver-b')
    soltar.llega()
    expect(await toque).toBe('stale')
    expect(a.cola()).toEqual([])
    expect(acciones()).toEqual(['release'])
  })
})

describe('la cuenta no cambia', () => {
  it('la espera acaba bien: sale una sola vez, y mientras tanto no se pinta como entregada ni cuenta como pendiente', async () => {
    const a = await abrirPestana()
    const { recojo, entrega } = await enEspera(a)
    expect([a.pendientes(), a.pintado()]).toEqual([0, undefined])
    recojo.llega()
    expect(await entrega).toBe('ok')
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', 'deliver'])
    expect(a.cola()).toEqual([])
  })

  it('el servidor la niega: se dice en un aviso, y no queda guardada para reenviarse', async () => {
    const a = await abrirPestana()
    contesta = { deliver: 409 }
    const { recojo, entrega } = await enEspera(a)
    recojo.llega()
    await expect(entrega).rejects.toMatchObject({ status: 409 })
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', 'deliver'])
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toEqual([expect.objectContaining({ detail: 'No se puede' })])
  })

  it('entra otra cuenta cuando ya había salido, y el servidor la niega: el aviso de siempre, sin reenviarse', async () => {
    const a = await abrirPestana()
    contesta = { deliver: 409 }
    const recojo = await a.deja('pickup')
    retenidas.deliver = null
    const entrega = a.toca('deliver')
    recojo.llega()
    await vi.waitFor(() => expect(retenidas.deliver).not.toBeNull())
    entra('driver-b')
    ;(retenidas.deliver as Viaje | null)?.llega()
    delete retenidas.deliver
    expect(await entrega).toBe('stale')
    entra('driver-a')
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', 'deliver'])
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toEqual([expect.objectContaining({ detail: 'No se puede' })])
  })

  it('no hay red al salir: queda guardada una vez', async () => {
    const a = await abrirPestana()
    const { recojo, entrega } = await enEspera(a)
    sinRed = true
    recojo.cae()
    expect(await entrega).toBe('queued')
    expect(a.cola().map((i) => i.action)).toEqual(['pickup', 'deliver'])
    expect(a.pintado()).toBe('delivered')
  })

  it('el reloj salta un minuto en plena espera: la cola no la envía por su cuenta', async () => {
    const a = await abrirPestana()
    const { recojo, entrega } = await enEspera(a)
    retenidas.deliver = null
    pasan(60_000, false)
    await a.vaciar()
    await vi.waitFor(() => expect(retenidas.deliver).not.toBeNull())
    ;(retenidas.deliver as Viaje | null)?.llega()
    delete retenidas.deliver
    expect(await entrega).toBe('ok')
    recojo.cae()
    await recojo.fin.catch(() => {})
    expect(acciones()).toEqual(['deliver'])
  })

  it('un «soltar» guardado de antes no se retira por una entrega que aún espera: el servidor la puede negar', async () => {
    const a = await abrirPestana()
    sinRed = true
    await a.toca('release')
    sinRed = false
    contesta = { deliver: 409 }
    const { recojo, entrega } = await enEspera(a)
    await a.vaciar()
    expect(a.cola().map((i) => i.action)).toEqual(['release', 'deliver'])
    recojo.cae()
    await expect(entrega).rejects.toMatchObject({ status: 409 })
  })
})

describe('se cierra la app, o hay otra pestaña', () => {
  it('se recarga mientras espera: al volver sigue guardada, se pinta entregada y sale una vez', async () => {
    const a = await abrirPestana()
    const { entrega } = await enEspera(a)
    // La página de antes murió: nadie contesta a sus peticiones ni sigue su espera.
    pestanas.length = 0
    const nueva = await abrirPestana()
    expect([nueva.pendientes(), nueva.pintado()]).toEqual([1, 'delivered'])
    // Su apunte sigue vivo unos segundos: la cola aún no sabe que murió.
    await nueva.vaciar()
    expect(llegaron).toEqual([])
    vi.spyOn(performance, 'now').mockImplementation(() => 0)
    pasan(46_000, false)
    await nueva.vaciar()
    await nueva.vaciar()
    expect(acciones()).toEqual(['deliver'])
    expect(llegaron[0]).toEqual(ENTREGA)
    expect(nueva.cola()).toEqual([])
    // En la prueba la página vieja sigue viva: se deja acabar para que no envíe en la siguiente.
    pasan(46_000)
    await entrega
    expect(acciones()).toEqual(['deliver'])
  })

  it('otra pestaña abierta no se adelanta a la espera, y sale una sola vez', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const { recojo, entrega } = await enEspera(a)
    await b.vaciar()
    expect(llegaron).toEqual([])
    recojo.llega()
    expect(await entrega).toBe('ok')
    await b.vaciar()
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', 'deliver'])
    expect([...a.cola(), ...b.cola()]).toEqual([])
  })

  it('la que esperaba se congeló y la otra ya la envió: al despertar no la repite', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const { entrega } = await enEspera(a)
    pasan(46_000)
    await b.vaciar()
    expect(acciones()).toEqual(['deliver'])
    expect(await entrega).toBe('ok')
    await a.vaciar()
    expect(acciones()).toEqual(['deliver'])
    expect(a.cola()).toEqual([])
  })

  it('la otra pestaña ya la envió y después entró otra cuenta: la que esperaba no dice «ok», que enseñaría el cobro', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const { entrega } = await enEspera(a)
    // Para la otra pestaña el apunte venció; la que espera sigue parada.
    vi.spyOn(performance, 'now').mockImplementation(() => 0)
    pasan(46_000, false)
    await b.vaciar()
    entra('driver-b')
    expect(await entrega).toBe('stale')
    expect(acciones()).toEqual(['deliver'])
  })

  it('tras esperar 20 s, la entrega viaja 30 s más: su apunte se renovó y la otra pestaña no la envía a la vez', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const { entrega } = await enEspera(a)
    retenidas.deliver = null
    pasan(20_500)
    await vi.waitFor(() => expect(retenidas.deliver).not.toBeNull())
    const viaje = retenidas.deliver as Viaje | null
    delete retenidas.deliver
    pasan(30_000)
    await b.vaciar()
    expect(llegaron).toEqual([])
    viaje?.llega()
    expect(await entrega).toBe('ok')
    await b.vaciar()
    expect(acciones()).toEqual(['deliver'])
  })

  it('con dos pestañas, entra otra cuenta y vuelve la primera: la envía una sola', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const { recojo, entrega } = await enEspera(a)
    entra('driver-b')
    recojo.llega()
    expect(await entrega).toBe('stale')
    await Promise.all([a.vaciar(), b.vaciar()])
    expect(acciones()).toEqual(['pickup'])
    entra('driver-a')
    await Promise.all([a.vaciar(), b.vaciar()])
    await a.vaciar()
    expect(acciones()).toEqual(['pickup', 'deliver'])
    expect(b.cola()).toEqual([])
  })
})

function sinSitio() {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('lleno', 'QuotaExceededError')
  })
}

describe('sin nada delante: se guarda antes de enviarla (CAX-D-004)', () => {
  it.each([
    'deliver',
    'no_show',
  ])('«%s» viajando y se cierra la app: al volver sigue guardada con su dueño, su pago y su clave, y sale una vez', async (accion) => {
    const a = await abrirPestana()
    const viaje = await a.deja(accion)
    pestanas.length = 0
    const nueva = await abrirPestana()
    expect(nueva.cola()).toEqual([
      expect.objectContaining({
        action: accion,
        ownerId: 'driver-a',
        shortId: 'ABCD2345',
        params: accion === 'deliver' ? PAGO : {},
      }),
    ])
    expect(nueva.pendientes()).toBe(1)
    // Su apunte sigue vivo unos segundos: aún puede estar viajando.
    await nueva.vaciar()
    expect(llegaron).toEqual([])
    pasan(46_000)
    await nueva.vaciar()
    await nueva.vaciar()
    expect(acciones()).toEqual([accion])
    expect(nueva.cola()).toEqual([])
    // La clave es la del primer envío.
    viaje.llega()
    await viaje.fin
    expect(llegaron[1]?.key).toBe(llegaron[0]?.key)
  })

  it('mientras viaja, ni la cola ni otra pestaña la envían, aunque el reloj salte; y no se pinta como hecha', async () => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const viaje = await a.deja('deliver')
    expect([a.pendientes(), a.pintado()]).toEqual([0, undefined])
    await a.vaciar()
    await b.vaciar()
    pasan(60_000)
    await a.vaciar()
    expect(llegaron).toEqual([])
    viaje.llega()
    expect(await viaje.fin).toBe('ok')
    await a.vaciar()
    await b.vaciar()
    expect(acciones()).toEqual(['deliver'])
    expect(a.cola()).toEqual([])
  })

  // La pantalla que la envió puede no estar ya: nada de esto depende de que ella diga el error.
  it.each(
    ['deliver', 'no_show'].flatMap((accion) =>
      [500, 503, 401, 408, 429].map((status) => [accion, status] as const),
    ),
  )('«%s» y el servidor contesta %i: no ha decidido nada; queda guardada, se ve pendiente y sale una vez con su clave', async (accion, status) => {
    const a = await abrirPestana()
    contesta = { [accion]: status }
    expect(await a.toca(accion)).toBe('queued')
    const [guardada] = a.cola()
    expect(guardada).toMatchObject({ action: accion, ownerId: 'driver-a', key: llegaron[0]?.key })
    expect(a.pendientes()).toBe(1)
    expect(a.avisos()).toEqual([expect.objectContaining({ key: guardada?.key, pending: true })])
    contesta = {}
    await a.vaciar()
    await a.vaciar()
    expect(llegaron.map((e) => e.key)).toEqual([guardada?.key, guardada?.key])
    expect([a.cola(), a.avisos()]).toEqual([[], []])
  })

  it.each([
    'deliver',
    'no_show',
  ])('«%s» y el servidor la niega (409): queda el aviso y no se reenvía; al tocar otra vez, el aviso se va', async (accion) => {
    const a = await abrirPestana()
    contesta = { [accion]: 409 }
    await expect(a.toca(accion)).rejects.toMatchObject({ status: 409 })
    await a.vaciar()
    expect(acciones()).toEqual([accion])
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toEqual([
      expect.objectContaining({ shortId: 'ABCD2345', detail: 'No se puede' }),
    ])
    const otra = await a.deja(accion)
    expect(a.avisos()).toEqual([])
    contesta = {}
    otra.llega()
    expect(await otra.fin).toBe('ok')
  })

  const ENTREGADO = { ...PEDIDO, status: 'delivered', paymentReal: 'paid_cash' }
  const NO_VINO = { ...PEDIDO, status: 'cancelled', cancelReason: 'no_show' }

  // Otro teléfono, o un envío anterior que sí entró: decir «no se registró» sería mentira.
  it.each([
    ['deliver', ENTREGADO],
    ['no_show', NO_VINO],
  ] as const)('«%s» negado (409) porque ya estaba hecho igual: cuenta como hecho, sin aviso', async (accion, comoEsta) => {
    const a = await abrirPestana()
    contesta = { [accion]: 409 }
    pedido = comoEsta
    expect(await a.toca(accion)).toBe('ok')
    await a.vaciar()
    expect([acciones(), a.cola(), a.avisos()]).toEqual([[accion], [], []])
  })

  it('negada porque ya estaba, y entró otra cuenta mientras viajaba: tampoco deja un aviso falso', async () => {
    const a = await abrirPestana()
    const viaje = await a.deja('deliver')
    contesta = { deliver: 409 }
    pedido = ENTREGADO
    entra('driver-b')
    viaje.llega()
    expect(await viaje.fin).toBe('stale')
    entra('driver-a')
    expect([a.cola(), a.avisos()]).toEqual([[], []])
  })

  it('ya figura entregada con otro pago: se dice eso, no el texto del rechazo', async () => {
    const a = await abrirPestana()
    contesta = { deliver: 409 }
    pedido = { ...ENTREGADO, paymentReal: 'paid_yape' }
    await expect(a.toca('deliver')).rejects.toMatchObject({ status: 409 })
    expect(a.cola()).toEqual([])
    expect(a.avisos()).toEqual([
      expect.objectContaining({ detail: expect.stringContaining('otra forma de pago') }),
    ])
  })

  it.each([
    'caido',
    'sin red',
  ] as const)('negada y no se puede preguntar cómo está (%s): sigue pendiente, y la cola lo aclara después', async (como) => {
    const a = await abrirPestana()
    contesta = { deliver: 409 }
    pedido = como
    expect(await a.toca('deliver')).toBe('queued')
    expect(a.cola()).toHaveLength(1)
    expect(a.avisos()).toEqual([expect.objectContaining({ pending: true })])
    pedido = ENTREGADO
    await a.vaciar()
    expect([a.cola(), a.avisos()]).toEqual([[], []])
  })

  it('el aviso del rechazo queda ANTES de retirar la copia: si se cierra la app en medio, no falta ninguno de los dos', async () => {
    const a = await abrirPestana()
    const viaje = await a.deja('deliver')
    contesta = { deliver: 409 }
    const enOrden: string[] = []
    const pon = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      k: string,
    ) {
      if (k.includes('discarded')) enOrden.push('aviso')
    })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation((k: string) => {
      if (k.includes('outbox')) enOrden.push('retira')
    })
    viaje.llega()
    await viaje.fin.catch(() => {})
    pon.mockRestore()
    expect(enOrden.slice(0, 2)).toEqual(['aviso', 'retira'])
  })

  it.each([
    ['se cae la red', (v: Viaje) => v.cae()],
    ['el servidor la niega porque ya está', (v: Viaje) => v.llega()],
  ])('se congeló viajando y otra pestaña ya la registró: %s, y no se repite ni se dice que falló', async (_caso, acaba) => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    const viaje = await a.deja('deliver')
    pasan(46_000)
    await b.vaciar()
    expect(acciones()).toEqual(['deliver'])
    contesta = { deliver: 409 }
    acaba(viaje as unknown as Viaje)
    expect(await viaje.fin).toBe('ok')
    expect(a.cola()).toEqual([])
  })

  it.each([
    'pickup',
    'arrived',
    'release',
  ])('«%s» no se guarda antes de enviarse (control)', async (accion) => {
    const a = await abrirPestana()
    await a.deja(accion)
    expect(a.cola()).toEqual([])
  })
})

describe('el teléfono no puede guardarla', () => {
  const SIN_GUARDAR = expect.objectContaining({
    orderId: 'order-1',
    ownerId: 'driver-a',
    unsaved: true,
    persisted: false,
  })

  it('sale igual, avisa mientras viaja y el aviso se va al registrarse', async () => {
    const a = await abrirPestana()
    sinSitio()
    const viaje = await a.deja('deliver')
    expect(a.avisos()).toEqual([SIN_GUARDAR])
    viaje.llega()
    expect(await viaje.fin).toBe('ok')
    expect(a.avisos()).toEqual([])
    expect(acciones()).toEqual(['deliver'])
  })

  it('el servidor la niega: el aviso pasa a decir el motivo', async () => {
    const a = await abrirPestana()
    sinSitio()
    contesta = { deliver: 409 }
    await expect(a.toca('deliver')).rejects.toMatchObject({ status: 409 })
    expect(a.avisos()).toEqual([expect.objectContaining({ detail: 'No se puede' })])
    expect(a.avisos()[0]).not.toHaveProperty('unsaved')
  })

  it('se cae la red: se dice que falló y el aviso sigue, hasta que una entrega de ese pedido queda registrada', async () => {
    const a = await abrirPestana()
    const lleno = sinSitio()
    sinRed = true
    await expect(a.toca('deliver')).rejects.toBeInstanceOf(TypeError)
    expect(a.avisos()).toEqual([SIN_GUARDAR])
    sinRed = false
    lleno.mockRestore()
    expect(await a.toca('deliver')).toBe('ok')
    expect(a.avisos()).toEqual([])
  })

  it.each([
    'deliver',
    'no_show',
    'release',
  ])('«%s» cuatro veces sin red: un solo aviso, el último', async (accion) => {
    const a = await abrirPestana()
    sinSitio()
    sinRed = true
    for (let i = 0; i < 4; i++) await a.toca(accion).catch(() => {})
    expect(a.avisos()).toEqual([SIN_GUARDAR])
  })

  it('el aviso guardado de antes no se queda junto al nuevo que no cabe; el de otra acción, otro pedido u otra cuenta, sí', async () => {
    const a = await abrirPestana()
    const { recordDiscardedDelivery: anota } = await import('../discarded-deliveries')
    const viejo = { orderId: 'order-1', shortId: null, detail: 'x', at: 1, ownerId: 'driver-a' }
    anota({ ...viejo, key: 'misma' })
    anota({ ...viejo, key: 'otra-accion', action: 'release' })
    anota({ ...viejo, key: 'otro-pedido', orderId: 'order-2' })
    anota({ ...viejo, key: 'otra-cuenta', ownerId: 'driver-b' })
    sinSitio()
    anota({ ...viejo, key: 'nueva', at: 2, unsaved: true })
    expect(a.avisos().map((d) => d.key)).toEqual(['otra-accion', 'otro-pedido', 'nueva'])
    entra('driver-b')
    expect(a.avisos().map((d) => d.key)).toEqual(['otra-cuenta'])
  })

  it('se cae la red cuando ya hay sitio: queda guardada, y el aviso pasa a pendiente', async () => {
    const a = await abrirPestana()
    const lleno = sinSitio()
    const viaje = await a.deja('deliver')
    lleno.mockRestore()
    viaje.cae()
    expect(await viaje.fin).toBe('queued')
    expect(a.pendientes()).toBe(1)
    expect(a.avisos()).toEqual([expect.objectContaining({ pending: true })])
    expect(a.avisos()[0]).not.toHaveProperty('unsaved')
  })
})

describe('se toca antes de saber de quién es la sesión', () => {
  /** La lectura de la sesión se queda colgada, y se toca «Entregar». */
  async function tocaSinDueno() {
    const a = await abrirPestana({ sinDueno: true })
    let seguir: () => void = () => {}
    alLeerSesion = new Promise((r) => {
      seguir = r
    })
    const entrega = a.toca('deliver')
    entrega.catch(() => {})
    return { a, entrega, seguir }
  }

  it('se cierra la app: queda guardada sin dueño; otra cuenta no la envía, y sale cuando el servidor dice que es de A', async () => {
    const { a, entrega, seguir } = await tocaSinDueno()
    expect(a.cola()).toEqual([expect.objectContaining({ action: 'deliver', params: PAGO })])
    expect(a.cola()[0]?.ownerId).toBeUndefined()
    // Es de ahora, no de una versión anterior: mientras viaja no se avisa.
    expect(a.avisaDeLoHeredado()).toBe(false)
    // La página de antes murió sin llegar a enviar.
    alLeerSesion = null
    pestanas.length = 0
    pasan(46_000)
    cuenta = 'driver-b'
    const b = await abrirPestana()
    await b.vaciar()
    expect(llegaron).toEqual([])
    expect(b.cola()).toHaveLength(1)
    cuenta = 'driver-a'
    const nueva = await abrirPestana()
    await nueva.vaciar()
    await nueva.vaciar()
    expect(llegaron).toEqual([ENTREGA])
    expect(nueva.cola()).toEqual([])
    // En la prueba la página vieja sigue viva: se deja acabar.
    seguir()
    await entrega.catch(() => {})
  })

  it('la sesión se resuelve durante la lectura: no sale firmada a ciegas, pero queda guardada y sale una vez', async () => {
    const { a, entrega, seguir } = await tocaSinDueno()
    entra('driver-a')
    seguir()
    expect(await entrega).toBe('stale')
    alLeerSesion = null
    await a.vaciar()
    await a.vaciar()
    expect(llegaron).toEqual([ENTREGA])
    expect(a.cola()).toEqual([])
  })

  it('al leer la sesión se le pone dueño antes de enviarla', async () => {
    const a = await abrirPestana({ sinDueno: true })
    const viaje = await a.deja('deliver')
    expect(a.cola()).toEqual([expect.objectContaining({ ownerId: 'driver-a', params: PAGO })])
    viaje.llega()
    expect(await viaje.fin).toBe('ok')
    expect(a.cola()).toEqual([])
  })

  it.each([
    'sin red',
    401,
  ])('no hay sesión (%s): queda guardada sin dueño, y sale cuando el servidor dice que es de A', async (fallo) => {
    cuenta = null
    sinRed = fallo === 'sin red'
    contesta = { deliver: 401 }
    const a = await abrirPestana()
    expect(await a.toca('deliver')).toBe('queued')
    expect(a.cola()).toEqual([expect.objectContaining({ action: 'deliver', params: PAGO })])
    sinRed = false
    contesta = {}
    llegaron.length = 0
    entra('driver-a')
    await a.vaciar()
    await a.vaciar()
    expect(llegaron).toEqual([ENTREGA])
    expect(a.cola()).toEqual([])
  })
})
