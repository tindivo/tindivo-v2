// @vitest-environment jsdom
import { stringFromBase64URL } from '@supabase/ssr'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cambios, entra, montarNavegador, pausa, red, reposar, sinSesion } from './navegador'

/**
 * Lo que enseña una pantalla es de la cuenta con la que se cargó (CA-ACC-13): si en otra pestaña esa cuenta sale, o entra
 * otra sin que salga, se retira sin tocar nada, y lo que el servidor conteste tarde no lo trae de vuelta. Son las
 * pantallas de verdad; se simulan la red, el mapa y las cookies que deja la otra pestaña.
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
vi.mock('@/components/map-picker', () => ({ MapPicker: () => null }))
vi.mock('@/components/push-permission-sheet', () => ({ PushPermissionSheet: () => null }))
vi.mock('@/features/tracking/components/tracking-alert-channel', () => ({
  TrackingAlertChannel: () => null,
}))

const NO_SE_ENVIO = 'No se envió: entró otra cuenta. Entra con la tuya.'
const CORTO = 'ABCD2345'
const PEDIDO = '11111111-1111-4111-8111-111111111111'

/** Lo de cada cuenta lleva su letra: nada de A puede leerse cuando A ya no está. */
const DE_A = /ANA|987654321|Jr\. Lima|portón azul|PEDIDOA1|cliente-a|CEVICHE/
const quien = (init: RequestInit) => {
  const token = (new Headers(init.headers).get('authorization') ?? '').split('.')[1]
  return token ? (JSON.parse(stringFromBase64URL(token)).sub as string) : 'nadie'
}
const segun = (a: unknown, b: unknown, nadie: unknown) => (_url: URL, init: RequestInit) => {
  const de = quien(init)
  return Response.json(de === 'cliente-a' ? a : de === 'cliente-b' ? b : nadie)
}
const direccion = (id: string, line: string) => ({
  id,
  label: 'Casa',
  line,
  reference: 'Al frente del parque',
  is_default: true,
  coordinates_lat: -9.17,
  coordinates_lng: -78.28,
  location_accuracy_m: 8,
  location_confirmed_at: '2026-01-01T00:00:00Z',
})
const pedido = (short_id: string, plato: string) => ({
  id: PEDIDO,
  short_id,
  status: 'preparing',
  business_id: 'n1',
  order_amount: 20,
  delivery_fee: 2,
  delivery_method: 'delivery',
  created_at: new Date().toISOString(),
  cancel_reason: null,
  comprobante_prepago_url: null,
  customer_order_items: [{ item_name_snapshot: plato, quantity: 1 }],
})
const perfil = (full_name: string, phone: string) => ({
  full_name,
  phone,
  phone_verified_at: '2026-01-01T00:00:00Z',
  contraentrega_blocked: false,
  blocked_until: null,
})
const PERFILES = segun([perfil('ANA', '987654321')], [perfil('BETO', '911111111')], [])
const DIRECCIONES = segun([direccion('a', 'Jr. Lima 123')], [direccion('b', 'Av. Piura 9')], [])
const PEDIDOS = segun([pedido('PEDIDOA1', 'CEVICHE')], [pedido('PEDIDOB1', 'POLLO')], [])

let cerrar: () => void = () => {}

async function abrir(pantalla: () => Promise<ReactElement>) {
  vi.resetModules()
  const elemento = await pantalla()
  const { act, Suspense } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const caja = document.createElement('div')
  document.body.append(caja)
  const raiz = createRoot(caja)
  await act(async () => {
    raiz.render(<Suspense>{elemento}</Suspense>)
    await reposar(80)
  })
  cerrar = () => {
    act(() => raiz.unmount())
    caja.remove()
  }
  return {
    texto: () => document.body.textContent ?? '',
    fotos: () => [...document.querySelectorAll('img')].map((i) => i.getAttribute('src') ?? ''),
    valores: () =>
      [...document.querySelectorAll('input,textarea')].map((c) => (c as HTMLInputElement).value),
    espera: (ms = 60) => act(async () => void (await reposar(ms))),
    tocar: (texto: string) =>
      act(async () => {
        const botones = [...document.querySelectorAll('button')]
        const dice = (x: Element) => (x.getAttribute('aria-label') ?? x.textContent ?? '').trim()
        const b =
          botones.find((x) => dice(x) === texto) ??
          botones.find((x) => dice(x).endsWith(` ${texto}`)) ??
          botones.find((x) => dice(x).includes(texto))
        if (!b) throw new Error(`no hay botón «${texto}»: ${document.body.textContent}`)
        b.click()
        await reposar(60)
      }),
  }
}
type Pantalla = Awaited<ReturnType<typeof abrir>>

const CASOS: [string, () => void][] = [
  ['entra B sin que A salga', () => entra('cliente-b')],
  ['A sale', sinSesion],
]
/** Nadie toca nada: lo mira sola. */
const SOLA_MS = 1400

const cuenta = () =>
  abrir(async () => {
    const { default: Pagina } = await import('@/app/cuenta/page')
    return <Pagina />
  })
const historial = () =>
  abrir(async () => {
    const { default: Pagina } = await import('@/app/pedidos/page')
    return <Pagina />
  })
const params = Promise.resolve({ shortId: CORTO })
const seguimiento = () =>
  abrir(async () => {
    const { default: Pagina } = await import('@/app/pedido/[shortId]/page')
    return <Pagina params={params} />
  })

beforeEach(() => {
  montarNavegador()
  for (const f of Object.values(ir)) f.mockClear()
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'WebSocket',
    class {
      close() {}
      send() {}
    },
  )
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red.responde = {
    '/rest/v1/customer_profiles': PERFILES,
    '/rest/v1/customer_addresses': DIRECCIONES,
    '/rest/v1/orders': PEDIDOS,
    // Otro negocio en la respuesta: la bolsa se da por no comprobada, sin montar un menú entero.
    '/public/businesses/negocio-1': () =>
      Response.json({ data: { business: { id: 'otro', accepts_web_delivery: true } } }),
    '/public/businesses': () => Response.json({ data: [{ id: 'n1', name: 'La Florencia' }] }),
  }
  entra('cliente-a')
})
afterEach(async () => {
  cerrar()
  cerrar = () => {}
  await reposar()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.each(CASOS)('%s en otra pestaña', (caso, cambia) => {
  const entroB = caso.startsWith('entra')

  it('Mi cuenta: perfil, celular, direcciones e historial se retiran solos', async () => {
    const p = await cuenta()
    for (const dato of ['ANA', '987654321', 'Jr. Lima', 'cliente-a@'])
      expect(p.texto()).toContain(dato)
    cambia()
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toMatch(DE_A)
    if (entroB) expect(p.texto()).toContain('BETO')
    else expect(ir.replace.mock.calls).toEqual([['/entrar?next=/cuenta']])
  })

  it('Mi cuenta con la hoja del nombre o de una dirección abierta: lo escrito tampoco queda', async () => {
    for (const hoja of ['Editar perfil', 'Editar']) {
      entra('cliente-a')
      const p = await cuenta()
      await p.tocar(hoja)
      expect(p.valores().join()).toMatch(DE_A)
      cambia()
      await p.espera(SOLA_MS)
      expect(p.valores().join()).not.toMatch(DE_A)
      expect(p.texto()).not.toMatch(DE_A)
      if (entroB) expect(p.texto()).toContain(NO_SE_ENVIO)
      cerrar()
      cerrar = () => {}
    }
  })

  it.each([
    ['Mi cuenta', cuenta, '/rest/v1/customer_addresses', DIRECCIONES],
    ['Mis pedidos', historial, '/rest/v1/orders', PEDIDOS],
  ])('%s: lo que se pidió con A y llega después no se enseña', async (_n, pantalla, ruta, datos) => {
    const tarde = pausa<Response>()
    const deA = datos(new URL('http://x'), { headers: tokenDeA() })
    red.responde[ruta] = (url, init) =>
      quien(init) === 'cliente-a' ? tarde.espera : datos(url, init)
    const p = await pantalla()
    cambia()
    await p.espera(SOLA_MS)
    tarde.soltar(deA)
    await p.espera(100)
    expect(p.texto()).not.toMatch(DE_A)
  })

  it('Mi cuenta: tampoco si llega antes de que la pantalla se entere', async () => {
    const tarde = pausa<Response>()
    const deA = DIRECCIONES(new URL('http://x'), { headers: tokenDeA() })
    red.responde['/rest/v1/customer_addresses'] = (url, init) =>
      quien(init) === 'cliente-a' ? tarde.espera : DIRECCIONES(url, init)
    const p = await cuenta()
    cambia()
    tarde.soltar(deA)
    await p.espera(100)
    expect(p.texto()).not.toContain('Jr. Lima')
  })

  it('Mis pedidos', async () => {
    const p = await historial()
    expect(p.texto()).toMatch(/CEVICHE.*PEDIDOA1/)
    cambia()
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toMatch(DE_A)
    if (entroB) expect(p.texto()).toContain('POLLO')
    else expect(ir.replace.mock.calls).toEqual([['/entrar?next=/pedidos']])
  })

  describe('el seguimiento', () => {
    const RUTA = `cliente-a/${PEDIDO}/attempt-1-1700000000000.jpg`
    const FIRMADA = '/object/sign/payment-proofs/'
    const firma = () => Response.json({ signedURL: `${FIRMADA}${RUTA}?token=secreto` })
    beforeEach(() => {
      red.responde = {
        [`/public/orders/${CORTO}`]: () =>
          Response.json({
            shortId: CORTO,
            orderNumber: 1,
            businessName: 'La Florencia',
            status: 'validando',
            deliveryMethod: 'delivery',
            paymentIntent: 'prepaid',
            cancelReason: null,
            estimatedReadyAt: null,
            driverName: null,
            amount: 20,
            deliveryFee: 2,
            total: 22,
            proofAttempt: 1,
            proofUrl: RUTA,
            items: [],
          }),
        '/rest/v1/orders': segun({ id: PEDIDO, customer_notes: 'Es el portón azul' }, null, null),
        [FIRMADA]: firma,
      }
    })

    it('la nota y la captura, también en grande, se retiran; lo público queda', async () => {
      const p = await seguimiento()
      expect(p.texto()).toContain('portón azul')
      await p.tocar('Ver en pantalla completa')
      expect(p.fotos().filter((f) => f.includes('secreto'))).toHaveLength(2)
      cambia()
      await p.espera(SOLA_MS)
      expect(p.fotos().join()).not.toContain('secreto')
      expect(document.body.innerHTML).not.toContain('secreto')
      expect(document.querySelector('[role=dialog]')).toBeNull()
      expect(p.texto()).not.toContain('portón azul')
      expect(p.texto()).toContain('Verificando tu pago')

      entra('cliente-a')
      await p.espera(SOLA_MS)
      expect(p.fotos().join()).toContain('secreto')
    })

    it('la firma pedida con A que llega tarde no trae la captura', async () => {
      const tarde = pausa<Response>()
      red.responde[FIRMADA] = () => tarde.espera
      const p = await seguimiento()
      cambia()
      await p.espera(SOLA_MS)
      tarde.soltar(firma())
      await p.espera(100)
      expect(document.body.innerHTML).not.toContain('secreto')
    })
  })

  it('la dirección de arriba, en el inicio, con la hoja cerrada y abierta', async () => {
    for (const abierta of [false, true]) {
      entra('cliente-a')
      const p = await abrir(async () => {
        const { AddressBar } = await import('@/components/address-bar')
        return <AddressBar />
      })
      if (abierta) await p.tocar('Cambiar dirección de entrega')
      expect(p.texto()).toContain('Jr. Lima')
      cambia()
      await p.espera(SOLA_MS)
      expect(p.texto()).not.toMatch(DE_A)
      if (entroB) expect(p.texto()).toContain(abierta ? NO_SE_ENVIO : 'Av. Piura')
      cerrar()
      cerrar = () => {}
    }
  })

  it('los pedidos y entregas en curso, y el nombre del saludo', async () => {
    red.responde['/rest/v1/courier_orders'] = segun(
      [{ short_id: 'ENTREGAA', status: 'requested', origin_name: 'PEDIDOA1', driver_id: null }],
      [],
      [],
    )
    const p = await abrir(async () => {
      const { useHomeData } = await import('@/features/catalog/hooks/use-home-data')
      const { useActiveCourierOrders } = await import('../active-courier-orders')
      return <Inicio usa={() => ({ ...useHomeData(), entregas: useActiveCourierOrders() })} />
    })
    expect(p.texto()).toMatch(/cliente-a@.*PEDIDOA1.*ENTREGAA/)
    cambia()
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toMatch(DE_A)
    expect(p.texto()).not.toContain('ENTREGAA')
    if (entroB) expect(p.texto()).toMatch(/cliente-b@.*PEDIDOB1/)
  })

  it('las entregas de A que llegan tarde no se le enseñan a nadie', async () => {
    const tarde = pausa<Response>()
    red.responde['/rest/v1/courier_orders'] = (_u, init) =>
      quien(init) === 'cliente-a' ? tarde.espera : Response.json([])
    const p = await abrir(async () => {
      const { useActiveCourierOrders } = await import('../active-courier-orders')
      return <Inicio usa={() => useActiveCourierOrders()} />
    })
    cambia()
    await p.espera(SOLA_MS)
    tarde.soltar(
      Response.json([
        { short_id: 'ENTREGAA', status: 'requested', origin_name: 'x', driver_id: null },
      ]),
    )
    await p.espera(100)
    expect(p.texto()).not.toContain('ENTREGAA')
  })

  it('el envío de Entregas a medio escribir se olvida', async () => {
    const p = await abrir(async () => {
      const { CourierHost } = await import('@/features/courier/components/courier-host')
      return <CourierHost />
    })
    const { useCourierStore } = await import('@/features/courier/lib/store')
    const store = useCourierStore.getState()
    store.openSheet({ step: 'route' })
    store.updatePoint('destination', { contactName: 'ANA', contactPhone: '987654321' })
    cambia()
    await p.espera(SOLA_MS)
    expect(useCourierStore.getState().open).toBe(false)
    expect(JSON.stringify(useCourierStore.getState().draft)).not.toMatch(DE_A)
  })

  it('el mensaje de WhatsApp al negocio no lleva los datos de A', async () => {
    red.responde['/rest/v1/users'] = segun({ full_name: 'ANA' }, { full_name: 'BETO' }, null)
    const p = await abrir(async () => {
      const { CartBusinessGate } = await import('@/features/cart/components/cart-business-gate')
      const info = { mode: 'whatsapp', whatsappNumber: '51999999999' } as never
      return <CartBusinessGate info={info} layout="block" />
    })
    const enlace = () => decodeURIComponent(document.querySelector('a')?.href ?? '')
    expect(enlace()).toContain('Jr. Lima')
    cambia()
    await p.espera(SOLA_MS)
    expect(enlace()).not.toMatch(DE_A)
  })

  it('borrar la cuenta: el correo de A no se queda', async () => {
    const p = await abrir(async () => {
      const { DeleteAccountPanel } = await import(
        '@/features/account/components/delete-account-panel'
      )
      return <DeleteAccountPanel />
    })
    expect(p.texto()).toContain('cliente-a@')
    cambia()
    await p.espera(SOLA_MS)
    expect(p.texto()).not.toMatch(DE_A)
    if (entroB) expect(p.texto()).toContain('No borramos nada')
  })

  it('las hojas para completar los datos', async () => {
    red.responde['/rest/v1/customer_profiles'] = segun(
      { ...perfil('ANA', '987654321'), phone_verified_at: null },
      null,
      null,
    )
    const cerrada = vi.fn()
    const p = await abrir(async () => {
      const { PhoneGateModal } = await import('@/components/gates/phone-gate-modal')
      const { AuthOnboardingSheet } = await import(
        '@/components/auth-onboarding/auth-onboarding-sheet'
      )
      const { useOnboarding } = await import('../onboarding-store')
      useOnboarding.getState().openSheet({ step: 'google-name', path: 'google', fullName: 'ANA' })
      return (
        <>
          <PhoneGateModal onComplete={() => {}} onClose={cerrada} />
          <AuthOnboardingSheet />
        </>
      )
    })
    const { useOnboarding } = await import('../onboarding-store')
    expect(p.valores()).toContain('ANA')
    cambia()
    await p.espera(SOLA_MS)
    expect(p.valores().join()).not.toMatch(DE_A)
    if (entroB) expect(p.texto().split(NO_SE_ENVIO)).toHaveLength(3)
    else {
      expect(cerrada).toHaveBeenCalled()
      expect(useOnboarding.getState().open).toBe(false)
    }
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
      return p
    }
    const sinDatos = (p: Pantalla) => {
      expect(p.texto()).not.toMatch(DE_A)
      expect(p.valores().join()).not.toMatch(DE_A)
    }

    it('nombre, celular y dirección se retiran, y no se envía nada', async () => {
      const p = await abrirCheckout()
      expect(p.texto()).toContain('Jr. Lima')
      cambia()
      await p.espera(SOLA_MS)
      sinDatos(p)
      expect(cambios().filter((l) => l.includes('/customer/orders'))).toEqual([])
      if (entroB) {
        expect(p.texto()).toContain(NO_SE_ENVIO)
        await p.tocar('Cambiar de cuenta')
        await p.espera(SOLA_MS)
        expect(ir.replace.mock.calls).toEqual([['/entrar?next=%2Fcheckout']])
      } else {
        const { useOnboarding } = await import('../onboarding-store')
        expect(useOnboarding.getState().open).toBe(true)
      }
    })

    it('con el pedido en camino: se retiran ya, y después se dice en qué quedó', async () => {
      vi.stubGlobal('scrollTo', () => {})
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: {
          getCurrentPosition: (ok: (x: unknown) => void) =>
            ok({
              coords: { latitude: -9.17, longitude: -78.28, accuracy: 10 },
              timestamp: Date.now(),
            }),
        },
      })
      const tarde = pausa<Response>()
      Object.assign(red.responde, {
        '/customer/checkout/quote': () =>
          Response.json({
            data: {
              subtotal: '20.00',
              nominalDeliveryFee: '2.00',
              deliveryFee: '2.00',
              deliveryBand: 'near',
              freeDelivery: { applies: false, reason: null },
              total: '22.00',
            },
          }),
        '/customer/orders': () => tarde.espera,
      })
      const p = await abrirCheckout()
      await p.tocar('Confirmar pedido')
      cambia()
      await p.espera(SOLA_MS)
      sinDatos(p)
      expect(p.texto()).not.toContain(NO_SE_ENVIO)
      tarde.soltar(Response.json({ data: { id: 'o1', shortId: 'NUEVO123' } }))
      await p.espera(100)
      if (entroB) expect(p.texto()).toContain('Tu pedido sí se envió. Entra con tu cuenta')
      else expect(ir.replace).toHaveBeenCalledWith('/pedido/NUEVO123')
    })
  })
})

it('si la sesión solo falta un instante, mientras otra pestaña la escribe, nada se mueve', async () => {
  const p = await cuenta()
  const llegaron = red.llegaron.length
  sinSesion()
  document.dispatchEvent(new Event('visibilitychange'))
  await p.espera(50)
  entra('cliente-a')
  await p.espera(SOLA_MS)
  expect(p.texto()).toContain('Jr. Lima')
  expect(ir.replace).not.toHaveBeenCalled()
  expect(red.llegaron).toHaveLength(llegaron)
})

it('una dirección que se está guardando cuando entra B: no se afirma que no se envió', async () => {
  const p = await cuenta()
  await p.tocar('Editar')
  const guarda = pausa<Response>()
  const antes = red.responde['/rest/v1/customer_addresses']
  red.responde['/rest/v1/customer_addresses'] = (url, init) =>
    init.method === 'GET' || !init.method ? (antes?.(url, init) as Response) : guarda.espera
  await p.tocar('Guardar cambios')
  entra('cliente-b')
  await p.espera(SOLA_MS)
  expect(p.texto()).not.toMatch(DE_A)
  expect(p.texto()).not.toContain(NO_SE_ENVIO)
  guarda.soltar(Response.json([{ id: 'a' }]))
  await p.espera(SOLA_MS)
  expect(p.texto()).not.toMatch(DE_A)
})

function tokenDeA(): Record<string, string> {
  const cookie = document.cookie.split('; ').find((c) => c.startsWith('tindivo-customer-auth='))
  const sesion = JSON.parse(stringFromBase64URL((cookie ?? '').split('base64-')[1] ?? ''))
  return { authorization: `Bearer ${sesion.access_token}` }
}

/** Pinta lo que devuelven los ganchos del inicio. */
function Inicio({ usa }: { usa: () => unknown }) {
  return <p>{JSON.stringify(usa())}</p>
}
