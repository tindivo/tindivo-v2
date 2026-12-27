// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { entra, montarNavegador, pausa, red, reposar } from '@/lib/__tests__/navegador'
import type { CheckoutActions } from '../use-checkout-actions'
import type { CheckoutState } from '../use-checkout-state'

/**
 * De qué cuenta sale el pedido (CAX-D-013). Son reales el hook, el cliente de la API, la bolsa y `@supabase/auth-js`; se
 * simulan la red, el estado de la pantalla y la sesión que otra pestaña deja en las cookies.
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

const NO_SE_ENVIO = 'No se envió: entró otra cuenta. Entra con la tuya.'
const YA_SE_ENVIO = 'Tu pedido sí se envió. Entra con tu cuenta para verlo.'

const PLATO = {
  itemId: 'plato-1',
  name: 'Ceviche',
  unitPrice: 20,
  quantity: 1,
  modifiers: [],
  note: null,
  hue: 0,
  imageUrl: null,
}
/** Dónde guarda la bolsa `lib/cart.ts`. */
const BOLSA = 'tindivo-cart-v1'
const MENU = '/public/businesses/negocio-1'
const PEDIDOS = '/customer/orders'
const DIRECCION = 'POST /rest/v1/customer_addresses'
/** Otro negocio: la bolsa se da por no comprobada y el pedido sigue, sin montar un menú entero. */
const menuAjeno = () => Response.json({ data: { business: { id: 'otro' } } })
/** El total de la pantalla de abajo. */
const calculado = () => Response.json({ data: { total: '22.00' } })
const creado = () =>
  Response.json({ data: { id: 'o1', shortId: 'ABCD2345', status: 'x', total: 20 } })

const enviados = (ruta: string) => red.llegaron.filter((l) => l.includes(ruta))
const pedidos = () => enviados(`POST ${PEDIDOS}`)

let cerrar: () => void = () => {}

/** El checkout de A, con la bolsa llena y una dirección escrita a mano que aún no está guardada. */
async function abrirCheckout() {
  vi.resetModules()
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useCart } = await import('@/lib/cart')
  const { useCheckoutActions } = await import('../use-checkout-actions')
  const { getSupabaseBrowser } = await import('@/lib/supabase/client')
  useCart.getState().addLine('negocio-1', 'Al Punto', PLATO)

  const visto: { error: unknown; cargando: unknown; confirmado: unknown; ruta: unknown } = {
    error: null,
    cargando: false,
    confirmado: null,
    ruta: null,
  }
  const anotar = (campo: keyof typeof visto) => (v: unknown) => {
    visto[campo] = v
  }
  const pantalla = {
    deliveryMethod: 'delivery',
    pickupTiming: null,
    payment: 'prepaid',
    cashChoice: 'exact',
    cashCustom: '',
    total: 22,
    manualAddr: {
      label: 'Casa',
      line: 'Jr. Lima 1',
      reference: 'Al frente',
      coords: { lat: -9, lng: -78 },
    },
    userId: 'cliente-a',
    phone: '987654321',
    verifiedPhone: '987654321',
    name: 'Ana',
    customerNote: '',
    reference: 'Al frente',
    setError: anotar('error'),
    setLoading: anotar('cargando'),
    setConfirmed: anotar('confirmado'),
    router: { replace: anotar('ruta') },
    setLocating: () => {},
  }
  let acciones: CheckoutActions | undefined
  function Pantalla() {
    acciones = useCheckoutActions({ ...pantalla, cart: useCart() } as unknown as CheckoutState)
    return null
  }
  const raiz = createRoot(document.createElement('div'))
  await act(async () => raiz.render(<Pantalla />))
  cerrar = () => act(() => raiz.unmount())
  return {
    visto,
    auth: getSupabaseBrowser().auth,
    bolsa: () => useCart.getState().count(),
    confirmar: () => act(async () => acciones?.placeOrder({ skipGps: true })),
  }
}

beforeEach(() => {
  montarNavegador()
  red.responde = { [MENU]: menuAjeno, '/customer/checkout/quote': calculado, [PEDIDOS]: creado }
  vi.spyOn(console, 'error').mockImplementation(() => {})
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

describe('el pedido es de la cuenta que lo armó', () => {
  it('sin nadie más: sale a nombre de A, se vacía la bolsa y se abre su pedido (control)', async () => {
    const c = await abrirCheckout()
    await c.confirmar()
    expect(pedidos()).toEqual(['cliente-a POST /customer/orders'])
    expect(enviados(DIRECCION)).toHaveLength(1)
    expect(c.bolsa()).toBe(0)
    expect(c.visto.ruta).toBe('/pedido/ABCD2345')
  })

  it('B entra mientras se revisa la bolsa: ni la dirección ni el pedido salen, y se le dice', async () => {
    const c = await abrirCheckout()
    const menu = pausa<Response>()
    red.responde[MENU] = () => menu.espera
    const fin = c.confirmar()
    await vi.waitFor(() => expect(enviados(MENU)).toHaveLength(1))
    entra('cliente-b')
    menu.soltar(menuAjeno())
    await fin
    expect(red.llegaron.filter((l) => l.startsWith('cliente-b'))).toEqual([])
    expect(pedidos()).toEqual([])
    expect(c.bolsa()).toBe(1)
    expect(c.visto).toMatchObject({ error: NO_SE_ENVIO, cargando: false, ruta: null })
  })

  it('B entra mientras se lee el token del pedido: no sale', async () => {
    const c = await abrirCheckout()
    const leer = c.auth.getSession.bind(c.auth)
    const lectura = pausa<void>()
    let firmando = false
    vi.spyOn(c.auth, 'getSession').mockImplementation(async () => {
      // La dirección ya se guardó: lo que se firma ahora es el pedido.
      if (enviados(DIRECCION).length > 0) {
        firmando = true
        await lectura.espera
      }
      return leer()
    })
    const fin = c.confirmar()
    await vi.waitFor(() => expect(firmando).toBe(true))
    entra('cliente-b')
    lectura.soltar()
    await fin
    expect(pedidos()).toEqual([])
    expect(c.bolsa()).toBe(1)
    expect(c.visto).toMatchObject({ error: NO_SE_ENVIO, cargando: false, ruta: null })
  })

  it('B entra cuando el servidor dice que la clave ya se usó: no se manda otro', async () => {
    const c = await abrirCheckout()
    const primero = pausa<Response>()
    red.responde[PEDIDOS] = () => primero.espera
    const fin = c.confirmar()
    await vi.waitFor(() => expect(pedidos()).toHaveLength(1))
    entra('cliente-b')
    red.responde[PEDIDOS] = creado
    primero.soltar(
      Response.json({ code: 'idempotency_conflict', title: 'x', status: 409 }, { status: 409 }),
    )
    await fin
    expect(pedidos()).toEqual(['cliente-a POST /customer/orders'])
    expect(c.bolsa()).toBe(1)
    // Ya hay un pedido con esa clave: no se puede decir «No se envió».
    expect(c.visto).toMatchObject({
      error: 'No sabemos si tu pedido anterior llegó',
      cargando: false,
      ruta: null,
    })
  })

  /** A envía y B entra mientras el servidor crea el pedido. `entretanto`: lo que pasa antes de la respuesta. */
  async function enviarYQueEntreB(entretanto: () => void | Promise<void> = () => {}) {
    const c = await abrirCheckout()
    const servidor = pausa<Response>()
    red.responde[PEDIDOS] = () => servidor.espera
    const fin = c.confirmar()
    await vi.waitFor(() => expect(pedidos()).toHaveLength(1))
    entra('cliente-b')
    await entretanto()
    red.responde[PEDIDOS] = creado
    servidor.soltar(creado())
    await fin
    return c
  }
  /** Lo que se lee al recargar o en otra pestaña. */
  const bolsaGuardada = () =>
    JSON.parse(localStorage.getItem(BOLSA) ?? 'null').state as {
      businessId: string | null
      lines: { itemId: string; quantity: number }[]
    }

  it('B entra mientras el servidor crea el de A: no se abre, y la bolsa que ya salió no se puede volver a enviar', async () => {
    const c = await enviarYQueEntreB()
    expect(c.visto).toMatchObject({ error: YA_SE_ENVIO, cargando: false, ruta: null })
    expect(c.visto.confirmado).toMatchObject({ shortId: 'ABCD2345' })
    expect(c.bolsa()).toBe(0)
    expect(bolsaGuardada().lines).toEqual([])
    expect(pedidos()).toEqual(['cliente-a POST /customer/orders'])
  })

  it('si B ya puso otra cosa en la bolsa desde otra pestaña, esa se queda', async () => {
    const c = await enviarYQueEntreB(() => {
      const guardada = JSON.parse(localStorage.getItem(BOLSA) ?? 'null')
      guardada.state.businessId = 'negocio-2'
      guardada.state.lines = [{ ...PLATO, itemId: 'plato-de-b', quantity: 3, key: 'k' }]
      localStorage.setItem(BOLSA, JSON.stringify(guardada))
    })
    expect(bolsaGuardada().lines).toMatchObject([{ itemId: 'plato-de-b', quantity: 3 }])
    // Y en esta pestaña ya no queda la que salió.
    expect(c.bolsa()).toBe(3)
  })

  it('si en esta pestaña ya hay otra bolsa, se queda', async () => {
    const c = await enviarYQueEntreB(async () => {
      const { useCart } = await import('@/lib/cart')
      useCart.getState().addLine('negocio-2', 'La otra', { ...PLATO, itemId: 'nuevo' })
    })
    expect(c.bolsa()).toBe(1)
    expect(bolsaGuardada()).toMatchObject({ businessId: 'negocio-2', lines: [{ itemId: 'nuevo' }] })
  })
})
