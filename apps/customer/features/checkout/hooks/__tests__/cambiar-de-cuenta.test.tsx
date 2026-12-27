// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cambios,
  entra,
  guardada,
  montarNavegador,
  pausa,
  red,
  reposar,
} from '@/lib/__tests__/navegador'

/**
 * Lo que ve quien confirma un pedido cuando otra cuenta entró en el navegador, con la página del checkout de verdad: el
 * aviso y su salida de un toque. Se simulan la red y la sesión que otra pestaña deja en las cookies.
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
vi.mock('next/navigation', () => ({ useRouter: () => ir, usePathname: () => '/checkout' }))
vi.mock('@/components/otp-verification-sheet', () => ({ OtpVerificationSheet: () => null }))
vi.mock('@/features/checkout/components/address-selector-sheet', () => ({
  AddressSelectorSheet: () => null,
}))

// La primera prueba carga toda la página.
vi.setConfig({ testTimeout: 20_000 })

const PEDIDOS = '/customer/orders'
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
const creado = () =>
  Response.json({ data: { id: 'o1', shortId: 'ABCD2345', status: 'x', total: 20 } })
const CASA = {
  id: 'casa',
  label: 'Casa',
  line: 'Jr. Lima 123',
  reference: 'Al frente del parque',
  coordinates_lat: -9.17,
  coordinates_lng: -78.28,
  is_default: true,
}
const PERFIL = {
  full_name: 'Ana',
  phone: '987654321',
  phone_verified_at: '2026-01-01T00:00:00Z',
  contraentrega_blocked: false,
  blocked_until: null,
}

let cerrar: () => void = () => {}

async function abrirCheckout() {
  vi.resetModules()
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useCart } = await import('@/lib/cart')
  await useCart.persist.rehydrate()
  useCart.getState().addLine('negocio-1', 'Al Punto', PLATO)
  useCart.getState().setPaymentChoice({ intent: 'prepaid' })
  const { default: CheckoutPage } = await import('@/app/checkout/page')

  const caja = document.createElement('div')
  document.body.append(caja)
  const raiz = createRoot(caja)
  await act(async () => {
    raiz.render(<CheckoutPage />)
    await reposar(80)
  })
  cerrar = () => {
    act(() => raiz.unmount())
    caja.remove()
  }
  const botones = () => [...caja.querySelectorAll('button')].map((b) => b.textContent ?? '')
  return {
    bolsa: () => useCart.getState().count(),
    botones,
    aviso: () => [...caja.querySelectorAll('[role=alert]')].at(-1)?.textContent ?? null,
    espera: () => act(async () => void (await reposar(60))),
    tocar: (texto: string) =>
      act(async () => {
        const b = [...caja.querySelectorAll('button')].find((x) => x.textContent?.includes(texto))
        if (!b) throw new Error(`no hay botón «${texto}»: ${botones().join(' | ')}`)
        b.click()
        await reposar(60)
      }),
  }
}

beforeEach(() => {
  montarNavegador()
  for (const f of Object.values(ir)) f.mockClear()
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (ok: (p: unknown) => void) =>
        ok({ coords: { latitude: -9.17, longitude: -78.28, accuracy: 10 }, timestamp: Date.now() }),
    },
  })
  red.responde = {
    // Otro negocio en la respuesta: la bolsa se da por no comprobada y el pedido sigue, sin montar un menú entero.
    '/public/businesses/negocio-1': () =>
      Response.json({ data: { business: { id: 'otro', accepts_web_delivery: true } } }),
    '/rest/v1/customer_profiles': () => Response.json([PERFIL]),
    '/rest/v1/customer_addresses': () => Response.json([CASA]),
    '/customer/checkout/quote': () => Response.json({ data: { total: '22.00' } }),
    [PEDIDOS]: creado,
  }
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

const pedidos = () => red.llegaron.filter((l) => l.includes(`POST ${PEDIDOS}`))
const salidas = () => cambios().filter((l) => l.includes('/logout'))

/** B entra mientras el servidor crea el pedido de A. */
async function enviarYQueEntreB() {
  const p = await abrirCheckout()
  const servidor = pausa<Response>()
  red.responde[PEDIDOS] = () => servidor.espera
  await p.tocar('Confirmar pedido')
  expect(pedidos()).toHaveLength(1)
  entra('cliente-b')
  servidor.soltar(creado())
  await p.espera()
  return p
}

/** B entra antes de que salga. */
async function noSaleQueEntroB() {
  const p = await abrirCheckout()
  const menu = pausa<Response>()
  red.responde['/public/businesses/negocio-1'] = () => menu.espera
  await p.tocar('Confirmar pedido')
  entra('cliente-b')
  menu.soltar(Response.json({ data: { business: { id: 'otro', accepts_web_delivery: true } } }))
  await p.espera()
  expect(pedidos()).toEqual([])
  return p
}

describe('otra cuenta entró mientras se confirmaba', () => {
  it('el pedido sí salió: se dice, no se puede repetir, y un toque lleva a entrar para verlo', async () => {
    const p = await enviarYQueEntreB()
    expect(p.aviso()).toBe('Tu pedido sí se envió. Entra con tu cuenta para verlo.')
    expect(p.botones()).toEqual(['Cambiar de cuenta'])
    expect(p.bolsa()).toBe(0)
    // Ni al inicio por quedarse sin bolsa ni al pedido con la cuenta de otro.
    expect(ir.replace).not.toHaveBeenCalled()

    await p.tocar('Cambiar de cuenta')
    expect(salidas()).toEqual(['cliente-b POST /auth/v1/logout?scope=local'])
    expect(guardada()).toBeNull()
    expect(ir.replace.mock.calls).toEqual([['/entrar?next=%2Fpedido%2FABCD2345']])
  })

  it('el pedido no salió: un toque lleva a entrar y a confirmarlo, con la bolsa como estaba', async () => {
    const p = await noSaleQueEntroB()
    expect(p.aviso()).toBe('No se envió: entró otra cuenta. Entra con la tuya.')
    expect(p.botones().some((b) => b.includes('Confirmar pedido'))).toBe(false)

    await p.tocar('Cambiar de cuenta')
    expect(salidas()).toEqual(['cliente-b POST /auth/v1/logout?scope=local'])
    expect(guardada()).toBeNull()
    expect(p.bolsa()).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/entrar?next=%2Fcheckout']])
  })

  it('A ya volvió a entrar en otra pestaña: no se le cierra la sesión', async () => {
    const p = await enviarYQueEntreB()
    entra('cliente-a')
    await p.tocar('Cambiar de cuenta')
    expect(salidas()).toEqual([])
    expect(guardada()).toBe('cliente-a')
    expect(ir.replace.mock.calls).toEqual([['/entrar?next=%2Fpedido%2FABCD2345']])
  })

  it('A vuelve mientras se cierra la de B: la de A no se toca', async () => {
    const p = await enviarYQueEntreB()
    const cierre = pausa<Response>()
    red.responde['/logout'] = () => cierre.espera
    await p.tocar('Cambiar de cuenta')
    entra('cliente-a')
    cierre.soltar(new Response(null, { status: 204 }))
    await p.espera()
    expect(guardada()).toBe('cliente-a')
    expect(ir.replace.mock.calls).toEqual([['/entrar?next=%2Fpedido%2FABCD2345']])
  })

  it('sin red no se pudo cerrar la de B: se dice, y el botón sigue ahí para repetir', async () => {
    const p = await enviarYQueEntreB()
    red.responde['/logout'] = () => Promise.reject(new TypeError('Failed to fetch'))
    await p.tocar('Cambiar de cuenta')
    expect(p.aviso()).toBe('No pudimos cerrar tu sesión. Revisa tu internet e inténtalo de nuevo.')
    expect(ir.replace).not.toHaveBeenCalled()

    delete red.responde['/logout']
    await p.tocar('Cambiar de cuenta')
    expect(guardada()).toBeNull()
    expect(ir.replace).toHaveBeenCalledTimes(1)
  })
})

it('sin nadie más: se abre el pedido (control)', async () => {
  const p = await abrirCheckout()
  await p.tocar('Confirmar pedido')
  expect(pedidos()).toEqual(['cliente-a POST /customer/orders'])
  expect(p.bolsa()).toBe(0)
  expect(ir.replace.mock.calls).toEqual([['/pedido/ABCD2345']])
})
