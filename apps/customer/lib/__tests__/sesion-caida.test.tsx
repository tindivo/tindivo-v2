// @vitest-environment jsdom
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cambios,
  entra,
  guardada,
  montarNavegador,
  pausa,
  red,
  reposar,
  sinSesion,
} from './navegador'

/**
 * La sesión que se cae sin que nadie la cierre (CA-ACC-13). Si el servidor rechaza una renovación, auth-js la borra, y se
 * ve igual que una salida: lo de A se retira lo mismo, se pide entrar y lo escrito no se guarda. Con `@supabase/auth-js`
 * de verdad; se simulan la red y las otras pestañas.
 */
vi.mock('@supabase/ssr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@supabase/ssr')>()
  const build = real.createBrowserClient as (url: string, key: string, options: object) => unknown
  return {
    ...real,
    createBrowserClient: (url: string, key: string, options: object) =>
      build(url, key, { ...options, isSingleton: false }),
  }
})
const ir = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => ir,
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: (p: { children: ReactNode; href: string }) => <a href={p.href}>{p.children}</a>,
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/map-picker', () => ({ MapPicker: () => null, boundsFor: () => ({}) }))

const NOTA = 'Toca el timbre dos veces'
const NO_SE_ENVIO = 'No se envió: entró otra cuenta. Entra con la tuya.'
const SI_SE_ENVIO = 'Tu pedido sí se envió. Entra con tu cuenta para verlo.'
const NO_SE_SABE = 'No sabemos si tu pedido anterior llegó'
/** Nadie toca nada: lo mira sola. */
const SOLA_MS = 1400

let cerrar: () => void = () => {}

async function abrir(pantalla: () => Promise<ReactElement>) {
  vi.resetModules()
  const elemento = await pantalla()
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const caja = document.createElement('div')
  document.body.append(caja)
  const raiz = createRoot(caja)
  await act(async () => {
    raiz.render(elemento)
    await reposar(80)
  })
  cerrar = () => {
    act(() => raiz.unmount())
    caja.remove()
  }
  const hacer = (f: () => unknown, ms = 60) =>
    act(async () => {
      await f()
      await reposar(ms)
    })
  const campo = (rotulo: RegExp) => {
    const c = [...document.querySelectorAll<HTMLInputElement>('input,textarea')].find((x) =>
      rotulo.test(x.getAttribute('aria-label') ?? x.placeholder),
    )
    if (!c) throw new Error(`no hay campo ${rotulo}: ${document.body.textContent}`)
    return c
  }
  return {
    hacer,
    campo,
    texto: () => document.body.textContent ?? '',
    escrito: () =>
      [...document.querySelectorAll<HTMLInputElement>('input,textarea')]
        .map((c) => c.value)
        .join('|'),
    espera: (ms = 60) => hacer(() => {}, ms),
    escribir: (rotulo: RegExp, valor: string) =>
      hacer(() => {
        const c = campo(rotulo)
        const clase = c instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement
        Object.getOwnPropertyDescriptor(clase.prototype, 'value')?.set?.call(c, valor)
        c.dispatchEvent(new Event('input', { bubbles: true }))
      }),
    tocar: (texto: string) =>
      hacer(() => {
        const b = [...document.querySelectorAll('button')].find((x) =>
          (x.getAttribute('aria-label') ?? x.textContent ?? '').includes(texto),
        )
        if (!b) throw new Error(`no hay botón «${texto}»: ${document.body.textContent}`)
        b.click()
      }),
  }
}
type Pantalla = Awaited<ReturnType<typeof abrir>>

/** La sesión de A venció y el servidor no la renueva: auth-js la borra. */
async function seCae(p: Pantalla, status = 400) {
  const { getSupabaseBrowser } = await import('../supabase/client')
  red.responde['grant_type=refresh_token'] = () =>
    Response.json({ code: 'x', message: 'no' }, { status })
  await p.hacer(() => {
    entra('cliente-a', -60)
    return getSupabaseBrowser().auth.getSession()
  })
  expect(guardada()).toBeNull()
  await p.espera(SOLA_MS)
}
const ingreso = async () => (await import('../onboarding-store')).useOnboarding.getState()
/** Entra esa cuenta con la hoja de ingreso de esta pestaña, que se cierra sola al terminar. */
async function entraAqui(p: Pantalla, quien: string) {
  const hoja = await ingreso()
  await p.hacer(() => {
    entra(quien)
    hoja.closeSheet()
  }, SOLA_MS)
}
/** Cierra sesión con el botón, en otra pestaña: otra copia de los módulos sobre las mismas cookies. */
async function saleEnOtraPestana() {
  vi.resetModules()
  const { signOutDevice } = await import('../sign-out')
  expect(await signOutDevice()).toBe('ok')
}

beforeEach(() => {
  montarNavegador()
  for (const f of Object.values(ir)) f.mockClear()
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal('scrollTo', () => {})
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'WebSocket',
    class {
      close() {}
      send() {}
    },
  )
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const direccion = (id: string, line: string, is_default: boolean) => ({
    id,
    label: line,
    line,
    reference: 'Al frente del parque',
    is_default,
    coordinates_lat: -9.17,
    coordinates_lng: -78.28,
    location_accuracy_m: 8,
    location_confirmed_at: '2026-01-01T00:00:00Z',
  })
  red.responde = {
    '/rest/v1/customer_profiles': () =>
      Response.json([
        {
          full_name: 'ANA',
          phone: '987654321',
          phone_verified_at: '2026-01-01T00:00:00Z',
          contraentrega_blocked: false,
          blocked_until: null,
        },
      ]),
    '/rest/v1/customer_addresses': (url) =>
      Response.json(
        [direccion('a', 'Jr. Lima 123', true), direccion('b', 'Av. Piura 9', false)].filter(
          (d) => d.is_default || !url.search.includes('is_default=eq.true'),
        ),
      ),
    '/public/businesses/negocio-1': () =>
      Response.json({ data: { business: { id: 'otro', accepts_web_delivery: true } } }),
  }
  entra('cliente-a')
})
afterEach(async () => {
  cerrar()
  cerrar = () => {}
  await reposar()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('el checkout', () => {
  const abrirCheckout = async () => {
    const p = await abrir(async () => {
      const { useCart } = await import('../cart')
      await useCart.persist.rehydrate()
      useCart.getState().addLine('negocio-1', 'Al Punto', {
        itemId: 'plato-1',
        name: 'Lomo',
        unitPrice: 20,
        quantity: 1,
        modifiers: [],
        note: null,
        hue: 0,
        imageUrl: null,
      })
      useCart.getState().setPaymentChoice({ intent: 'pending_yape' })
      const { default: Pagina } = await import('@/app/checkout/page')
      return <Pagina />
    })
    await p.escribir(/timbre dos veces/, NOTA)
    return p
  }
  const vacio = (p: Pantalla) => {
    expect(p.escrito()).not.toContain(NOTA)
    expect(p.texto()).not.toMatch(/ANA|987654321|Jr\. Lima/)
  }

  it.each([
    400, 429, 500,
  ])('el servidor rechaza la renovación (%i): se oculta y pide entrar; lo escrito no vuelve', async (status) => {
    const p = await abrirCheckout()
    await seCae(p, status)
    vacio(p)
    expect((await ingreso()).open).toBe(true)
    await entraAqui(p, 'cliente-a')
    expect(p.campo(/timbre dos veces/).value).toBe('')
    expect(p.texto()).toContain('Jr. Lima')
  })

  it('entra B después de caerse: no ve lo que A escribía', async () => {
    const p = await abrirCheckout()
    await seCae(p)
    await entraAqui(p, 'cliente-b')
    expect(p.campo(/timbre dos veces/).value).toBe('')
  })
})

describe('Entregas', () => {
  const punto = (contactName: string, contactPhone: string) => ({
    contactName,
    contactPhone,
    coordinates: { lat: -9.17, lng: -78.28 },
    accuracyM: null,
    referenceText: `Casa azul de ${contactName}, frente al parque`,
  })
  const DE_A = /ANA|987654321|sobre rojo/
  const store = async () => (await import('@/features/courier/lib/store')).useCourierStore

  const abrirDetalles = async () => {
    red.responde['/rest/v1/users'] = () => Response.json([{ full_name: 'ANA' }])
    const p = await abrir(async () => {
      const { CourierHost } = await import('@/features/courier/components/courier-host')
      return <CourierHost />
    })
    const s = (await store()).getState()
    await p.hacer(() => {
      s.openSheet({ step: 'trip-details' })
      s.updatePoint('origin', punto('ANA', '987654321'))
      s.updatePoint('destination', punto('ROSA', '987654322'))
      s.updateDraft({ weightConfirmed: true, prepaidConfirmed: true })
    })
    await p.escribir(/Qué llevamos/, 'Un sobre rojo')
    return p
  }
  const creada = () =>
    Response.json({
      data: { id: 'e1', shortId: 'ENTREGA1', orderNumber: 1, status: 'requested', feeAmount: 5 },
    })
  const pedidas = () => cambios().filter((l) => l.includes('/customer/courier-orders'))

  const enElMapa = { open: true, step: 'pin-drop', editingPoint: 'origin' }
  const rechaza = () => Response.json({ code: 'conflict', detail: 'x' }, { status: 409 })

  it.each([
    'cliente-a',
    'cliente-b',
  ])('la sesión se cae: pide entrar, no se cierra callada, y entra %s: empieza de cero', async (quien) => {
    const p = await abrirDetalles()
    await seCae(p)
    expect(p.escrito()).not.toMatch(DE_A)
    expect(p.texto()).not.toMatch(DE_A)
    expect(JSON.stringify((await store()).getState().draft)).not.toMatch(DE_A)
    expect(await ingreso()).toMatchObject({ open: true, inPlace: true })
    await entraAqui(p, quien)
    expect((await store()).getState()).toMatchObject(enElMapa)
    expect(JSON.stringify((await store()).getState().draft)).not.toMatch(/ANA|ROSA|sobre rojo/)
  })

  it('cierra el ingreso sin entrar: no salta sola después', async () => {
    const p = await abrirDetalles()
    await seCae(p)
    const hoja = await ingreso()
    await p.hacer(() => hoja.closeSheet())
    entra('cliente-a')
    await p.espera(SOLA_MS)
    expect((await store()).getState().open).toBe(false)
  })

  it('con el seguimiento abierto, que es público, no se pide entrar', async () => {
    const p = await abrirDetalles()
    const s = await store()
    await p.hacer(() => s.getState().openTracking('ENTREGA1'))
    await seCae(p)
    expect(s.getState()).toMatchObject({ open: true, step: 'tracking' })
    expect((await ingreso()).open).toBe(false)
  })

  it('dejó a medias la de Rosa, pide otra para Luis y el servidor la rechaza: sigue en la de Luis', async () => {
    const p = await abrirDetalles()
    await seCae(p)
    const hoja = await ingreso()
    await p.hacer(() => hoja.closeSheet())
    entra('cliente-a')
    await p.espera(SOLA_MS)
    const s = (await store()).getState()
    await p.hacer(() => {
      s.openSheet({ step: 'trip-details' })
      s.updatePoint('origin', punto('ANA', '987654321'))
      s.updatePoint('destination', punto('LUIS', '987654323'))
      s.updateDraft({
        weightConfirmed: true,
        prepaidConfirmed: true,
        itemDescription: 'Unas llaves',
      })
    })
    red.responde['/customer/courier-orders'] = rechaza
    await p.tocar('Pedir entrega')
    expect(pedidas()).toHaveLength(1)
    expect((await store()).getState()).toMatchObject({
      open: true,
      step: 'trip-details',
      draft: { destination: { contactName: 'LUIS' }, itemDescription: 'Unas llaves' },
    })
    expect(p.texto()).not.toContain('Enviando')
  })

  it('la cookie no se puede leer justo cuando el servidor contesta: se dice que se pidió', async () => {
    const tarde = pausa<Response>()
    red.responde['/customer/courier-orders'] = () => tarde.espera
    const p = await abrirDetalles()
    await p.tocar('Pedir entrega')
    await p.hacer(() => {
      sinSesion()
      tarde.soltar(creada())
    })
    expect((await store()).getState()).toMatchObject({
      open: true,
      step: 'tracking',
      trackingShortId: 'ENTREGA1',
    })
  })

  it('A cierra sesión a propósito en otra pestaña con la solicitud en camino: también se dice que se pidió', async () => {
    const tarde = pausa<Response>()
    red.responde['/customer/courier-orders'] = () => tarde.espera
    const p = await abrirDetalles()
    const s = await store()
    await p.tocar('Pedir entrega')
    await p.hacer(saleEnOtraPestana, SOLA_MS)
    expect(s.getState().open).toBe(false)
    await p.hacer(() => tarde.soltar(creada()))
    expect(s.getState()).toMatchObject({
      open: true,
      step: 'tracking',
      trackingShortId: 'ENTREGA1',
    })
    expect(JSON.stringify(s.getState().draft)).not.toMatch(DE_A)
  })

  it('la sesión se cae con la solicitud en camino: se espera y se abre el seguimiento', async () => {
    const tarde = pausa<Response>()
    red.responde['/customer/courier-orders'] = () => tarde.espera
    const p = await abrirDetalles()
    await p.tocar('Pedir entrega')
    await seCae(p)
    expect(p.escrito()).not.toMatch(DE_A)
    expect((await ingreso()).open).toBe(false)
    await p.hacer(() => tarde.soltar(creada()))
    expect((await store()).getState()).toMatchObject({
      open: true,
      trackingShortId: 'ENTREGA1',
      step: 'tracking',
    })
  })

  it('la sesión se cae con la solicitud en camino y el servidor la rechaza: pide entrar', async () => {
    const tarde = pausa<Response>()
    red.responde['/customer/courier-orders'] = () => tarde.espera
    const p = await abrirDetalles()
    await p.tocar('Pedir entrega')
    await seCae(p)
    await p.hacer(() =>
      tarde.soltar(Response.json({ code: 'unauthorized', detail: 'x' }, { status: 401 })),
    )
    expect((await ingreso()).open).toBe(true)
    await entraAqui(p, 'cliente-a')
    expect((await store()).getState()).toMatchObject(enElMapa)
    expect(pedidas()).toHaveLength(1)
  })

  it.each([
    ['500', () => Response.json({}, { status: 500 })],
    [
      'sin red',
      () => {
        throw new TypeError('Failed to fetch')
      },
    ],
  ])('la sesión se cae con la solicitud en camino y no se sabe si entró (%s): se dice, con sus pedidos', async (_n, contesta) => {
    // Antes de que la pantalla se entere, y después de que ya se retiró.
    for (const enterada of [false, true]) {
      entra('cliente-a')
      const tarde = pausa<null>()
      red.responde['/customer/courier-orders'] = async () => {
        await tarde.espera
        return contesta()
      }
      const p = await abrirDetalles()
      await p.tocar('Pedir entrega')
      if (enterada) await seCae(p)
      else sinSesion()
      await p.hacer(() => tarde.soltar(null))
      await p.espera(SOLA_MS)
      expect(p.texto()).toContain(NO_SE_SABE)
      expect(p.escrito()).not.toMatch(DE_A)
      expect((await ingreso()).open).toBe(false)
      await p.tocar('Ver mis pedidos')
      expect(ir.push).toHaveBeenLastCalledWith('/pedidos')
      expect(p.texto()).not.toContain(NO_SE_SABE)
      cerrar()
      cerrar = () => {}
    }
  })

  it('A volvió a entrar antes de que se supiera: también se le dice que quedó en duda', async () => {
    const tarde = pausa<Response>()
    red.responde['/customer/courier-orders'] = () => tarde.espera
    const p = await abrirDetalles()
    await p.tocar('Pedir entrega')
    await seCae(p)
    entra('cliente-a')
    await p.espera(SOLA_MS)
    await p.hacer(() => tarde.soltar(Response.json({}, { status: 500 })))
    expect(p.texto()).toContain(NO_SE_SABE)
    expect(p.texto()).toContain('Ver mis pedidos')
  })

  it.each([
    ['se creó', creada],
    ['el servidor la rechazó', rechaza],
    ['no se supo', () => Response.json({}, { status: 500 })],
  ])('B ya está pidiendo lo suyo cuando se sabe de la de A y %s: ni se borra ni se le dice nada', async (_n, contesta) => {
    const deA = pausa<Response>()
    const deB = pausa<Response>()
    const p = await abrirDetalles()
    red.responde['/customer/courier-orders'] = () => deA.espera
    await p.tocar('Pedir entrega')
    entra('cliente-b')
    await p.espera(SOLA_MS)
    const s = await store()
    await p.hacer(() => {
      s.getState().openSheet({ step: 'trip-details' })
      s.getState().updatePoint('origin', punto('BETO', '987654324'))
      s.getState().updatePoint('destination', punto('CARLA', '987654325'))
      s.getState().updateDraft({
        weightConfirmed: true,
        prepaidConfirmed: true,
        itemDescription: 'Una torta',
      })
    })
    red.responde['/customer/courier-orders'] = () => deB.espera
    await p.tocar('Pedir entrega')
    expect(pedidas()).toHaveLength(2)
    await p.hacer(() => deA.soltar(contesta()))
    expect(s.getState()).toMatchObject({
      open: true,
      step: 'trip-details',
      notice: null,
      draft: { destination: { contactName: 'CARLA' }, itemDescription: 'Una torta' },
    })
    expect(s.getState().sending).not.toBeNull()
    for (const aviso of [SI_SE_ENVIO, NO_SE_ENVIO, NO_SE_SABE])
      expect(p.texto()).not.toContain(aviso)
    await p.hacer(() => deB.soltar(creada()))
    expect(s.getState()).toMatchObject({ step: 'tracking', trackingShortId: 'ENTREGA1' })
  })

  it.each([
    ['se creó', creada, SI_SE_ENVIO],
    ['el servidor la rechazó', rechaza, NO_SE_ENVIO],
    ['no se supo', () => Response.json({}, { status: 500 }), NO_SE_SABE],
  ])('entra B con la solicitud en camino y %s: se dice, sin lo de A ni su seguimiento', async (_n, contesta, aviso) => {
    // Enseguida, antes de que la pantalla se entere, y después de que ya se retiró.
    for (const ms of [0, SOLA_MS]) {
      entra('cliente-a')
      const tarde = pausa<Response>()
      red.responde['/customer/courier-orders'] = () => tarde.espera
      const p = await abrirDetalles()
      await p.tocar('Pedir entrega')
      entra('cliente-b')
      if (ms) await p.espera(ms)
      await p.hacer(() => tarde.soltar(contesta()))
      expect(p.texto()).toContain(aviso)
      expect(p.texto()).toContain('Cambiar de cuenta')
      expect(p.escrito()).not.toMatch(DE_A)
      expect((await store()).getState()).toMatchObject({ open: false, trackingShortId: null })
      await p.tocar('Cambiar de cuenta')
      expect(ir.replace).toHaveBeenLastCalledWith('/entrar?next=%2Fpedidos')
      cerrar()
      cerrar = () => {}
    }
  })

  it.each([
    ['', false],
    [' ni había cargado quién es A', true],
  ])('B ya estaba dentro al tocar, y la pantalla no se había enterado%s: no sale nada a su nombre', async (_n, sinIdentidad) => {
    red.responde['/customer/courier-orders'] = creada
    const direcciones = red.responde['/rest/v1/customer_addresses']
    if (sinIdentidad)
      red.responde['/rest/v1/customer_addresses'] = () => new Response('{}', { status: 500 })
    const p = await abrirDetalles()
    if (direcciones) red.responde['/rest/v1/customer_addresses'] = direcciones
    await p.hacer(() => entra('cliente-b'), 0)
    await p.tocar('Pedir entrega')
    expect(pedidas()).toEqual([])
    expect(p.texto()).toContain(NO_SE_ENVIO)
  })

  it('vuelve A: el aviso para A se quita', async () => {
    red.responde['/customer/courier-orders'] = creada
    const p = await abrirDetalles()
    await p.hacer(() => entra('cliente-b'), 0)
    await p.tocar('Pedir entrega')
    await p.espera(SOLA_MS)
    expect(p.texto()).toContain(NO_SE_ENVIO)
    entra('cliente-a')
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toContain(NO_SE_ENVIO)
  })

  it('vuelve A y no se sabe si su entrega entró: el aviso se queda, con sus pedidos', async () => {
    red.responde['/customer/courier-orders'] = async () => {
      entra('cliente-b')
      return Response.json({}, { status: 500 })
    }
    const p = await abrirDetalles()
    await p.tocar('Pedir entrega')
    await p.espera(SOLA_MS)
    expect(p.texto()).toContain('Cambiar de cuenta')
    entra('cliente-a')
    await p.espera(SOLA_MS)
    expect(p.texto()).toContain(NO_SE_SABE)
    expect(p.texto()).toContain('Ver mis pedidos')
  })
})

describe('lo que falta para pedir y la reseña pendiente', () => {
  const quien = (init: RequestInit) =>
    atob((new Headers(init.headers).get('authorization') ?? '').split('.')[1] ?? '').includes(
      'cliente-a',
    )

  it('el pedido con pago rechazado de A, que llega con B dentro, no bloquea a B', async () => {
    const tarde = pausa<Response>()
    red.responde['/rest/v1/orders'] = (_u, init) =>
      quien(init) ? tarde.espera : new Promise<Response>(() => {})
    const p = await abrir(async () => {
      const { useOrderReadiness } = await import('@/hooks/use-order-readiness')
      return <Pinta usa={() => useOrderReadiness('delivery')} />
    })
    await p.hacer(() => {
      entra('cliente-b')
      tarde.soltar(
        Response.json([{ id: 'o1', short_id: 'BLOQUEOA', cancelled_at: new Date().toISOString() }]),
      )
    }, 100)
    expect(p.texto()).not.toContain('BLOQUEOA')
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toContain('BLOQUEOA')
  })

  const resena = (de: string) => ({ orderId: de, shortId: `RESENA${de}`, tags: [] })
  const usarResena = () =>
    abrir(async () => {
      const { usePendingReview } = await import('@/features/reviews/hooks/use-pending-review')
      return <Pinta usa={() => usePendingReview(true)} />
    })

  it('la reseña pendiente es de cada cuenta', async () => {
    red.responde['/rpc/get_pending_review'] = (_u, init) =>
      Response.json(resena(quien(init) ? 'A' : 'B'))
    const p = await usarResena()
    expect(p.texto()).toContain('RESENAA')
    entra('cliente-b')
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toContain('RESENAA')
    expect(p.texto()).toContain('RESENAB')
    sinSesion()
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toContain('RESENA')
  })

  it('la de A que llega cuando ya entró B no se le pregunta', async () => {
    const tarde = pausa<Response>()
    red.responde['/rpc/get_pending_review'] = (_u, init) =>
      quien(init) ? tarde.espera : Response.json(null)
    const p = await usarResena()
    entra('cliente-b')
    await p.espera(SOLA_MS)
    await p.hacer(() => tarde.soltar(Response.json(resena('A'))))
    expect(p.texto()).not.toContain('RESENAA')
  })
})

function Pinta({ usa }: { usa: () => unknown }) {
  return <p>{JSON.stringify(usa())}</p>
}
