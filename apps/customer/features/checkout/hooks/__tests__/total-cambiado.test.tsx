// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cambios, entra, montarNavegador, pausa, red, reposar } from '@/lib/__tests__/navegador'
import type { PaymentChoice } from '@/lib/cart'

/**
 * El total del botón es el que se confirma (CA-CHK-18), con la página del checkout de verdad. El servidor de la prueba
 * hace lo que hace el real: cobra lo suyo, guarda cada pedido con su clave en la misma operación y devuelve el mismo si
 * se repite la clave con lo mismo dentro.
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

const NO_SE_SABE =
  'No sabemos si el pedido entró. Vuelve a tocar el botón: si ya entró, no se duplica.'
const CAMBIO = 'El total cambió a S/ 22.00. Revísalo y vuelve a confirmar.'
const SI_SE_ENVIO = 'Tu pedido sí se envió.'
const PENDIENTE = 'tindivo-pedido-pendiente'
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

/** Lo que decide el servidor en este momento. */
const servidor = {
  promo: false,
  platoGratis: false,
  pedidos: new Map<string, { cuerpo: string; shortId: string }>(),
  /** Lo que llegó a `POST /customer/orders`. */
  envios: [] as { clave: string; cuerpo: Record<string, unknown> }[],
  /** El pedido se crea, pero su respuesta no llega. */
  pierdeRespuesta: false,
  /** El pedido no llega a crearse. */
  sinLlegar: false,
  /** Pasa entre la última cotización y la creación. */
  antesDeCrear: null as (() => void) | null,
  /** Cómo va cada pedido ahora; sin nada, lo acaban de crear. */
  estado: {} as Record<string, string>,
}
const gratis = () => servidor.promo || servidor.platoGratis
const problema = (status: number, code: string, detail: string, reason?: string) =>
  Response.json({ code, title: 'x', status, detail, reason }, { status })

function totalDe(items: { quantity: number }[]) {
  const subtotal = 20 * items.reduce((n, i) => n + i.quantity, 0)
  const envio = gratis() ? 0 : 2
  return { subtotal, envio, total: (subtotal + envio).toFixed(2) }
}

function cotiza(_url: URL, init: RequestInit): Response {
  const { items } = JSON.parse(String(init.body)) as { items: { quantity: number }[] }
  const { subtotal, envio, total } = totalDe(items)
  return Response.json({
    data: {
      subtotal: subtotal.toFixed(2),
      deliveryBand: 'near',
      nominalDeliveryFee: '2.00',
      deliveryFee: envio.toFixed(2),
      freeDelivery: { applies: gratis(), reason: servidor.promo ? 'launch_promo' : null },
      total,
    },
  })
}

function crea(_url: URL, init: RequestInit): Promise<Response> | Response {
  const clave = new Headers(init.headers).get('idempotency-key') ?? ''
  // `expectedTotal` no cuenta para saber si es el mismo pedido.
  const { expectedTotal, ...resto } = JSON.parse(String(init.body))
  const cuerpo = JSON.stringify(resto)
  servidor.envios.push({ clave, cuerpo: { ...resto, expectedTotal } })
  if (servidor.sinLlegar) return Promise.reject(new TypeError('Failed to fetch'))
  servidor.antesDeCrear?.()
  servidor.antesDeCrear = null
  const previo = servidor.pedidos.get(clave)
  if (previo && previo.cuerpo !== cuerpo) {
    return problema(409, 'idempotency_conflict', 'Idempotency-Key reutilizada')
  }
  const { total } = totalDe(resto.items)
  if (!previo && expectedTotal !== undefined && expectedTotal !== total) {
    return problema(
      409,
      'conflict',
      `El total de tu pedido cambió: ahora es S/ ${total}.`,
      'total_changed',
    )
  }
  const pedido = previo ?? { cuerpo, shortId: `PEDIDO0${servidor.pedidos.size + 1}` }
  servidor.pedidos.set(clave, pedido)
  // La promo de lanzamiento es de una sola vez.
  servidor.promo = false
  if (servidor.pierdeRespuesta) return Promise.reject(new TypeError('Failed to fetch'))
  return Response.json({ data: { id: 'o1', shortId: pedido.shortId, status: 'x', total: 0 } })
}

function intento(url: URL): Response {
  const pedido = servidor.pedidos.get(url.pathname.split('/').at(-1) ?? '')
  return Response.json({
    data: pedido
      ? { state: 'created', order: { id: 'o1', shortId: pedido.shortId } }
      : { state: 'not_found', order: null },
  })
}

function seguimiento(url: URL): Response {
  const shortId = url.pathname.split('/').at(-1) ?? ''
  return Response.json({ shortId, status: servidor.estado[shortId] ?? 'pending_acceptance' })
}

let cerrar: () => void = () => {}

async function abrirCheckout(
  pago: Partial<PaymentChoice> = { intent: 'pending_yape' },
  recargada = false,
) {
  vi.resetModules()
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useCart } = await import('@/lib/cart')
  await useCart.persist.rehydrate()
  if (!recargada) {
    useCart.getState().addLine('negocio-1', 'Al Punto', PLATO)
    useCart.getState().setPaymentChoice(pago)
  }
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
    caja,
    botones,
    aviso: () => [...caja.querySelectorAll('[role=alert]')].at(-1)?.textContent ?? null,
    bolsa: () => useCart.getState().count(),
    agregar: () =>
      act(async () => {
        useCart.getState().addLine('negocio-1', 'Al Punto', { ...PLATO, itemId: 'plato-2' })
        await reposar(60)
      }),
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
  Object.assign(servidor, {
    promo: false,
    platoGratis: false,
    pedidos: new Map(),
    envios: [],
    pierdeRespuesta: false,
    sinLlegar: false,
    antesDeCrear: null,
    estado: {},
  })
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (ok: (p: unknown) => void) =>
        ok({ coords: { latitude: -9.17, longitude: -78.28, accuracy: 10 }, timestamp: Date.now() }),
    },
  })
  const perfil = {
    full_name: 'Ana',
    phone: '987654321',
    phone_verified_at: '2026-01-01T00:00:00Z',
    contraentrega_blocked: false,
    blocked_until: null,
  }
  const casa = {
    id: 'casa',
    label: 'Casa',
    line: 'Jr. Lima 123',
    reference: 'Al frente del parque',
    coordinates_lat: -9.17,
    coordinates_lng: -78.28,
    is_default: true,
  }
  red.responde = {
    // Otro negocio en la respuesta: la bolsa se da por no comprobada y el pedido sigue, sin montar un menú entero.
    '/public/businesses/negocio-1': () =>
      Response.json({ data: { business: { id: 'otro', accepts_web_delivery: true } } }),
    '/rest/v1/customer_profiles': () => Response.json([perfil]),
    '/rest/v1/customer_addresses': () => Response.json([casa]),
    '/rpc/current_customer_promo_free_delivery': () =>
      Response.json({ eligible: servidor.promo, reason: servidor.promo ? 'active' : 'exhausted' }),
    '/rpc/cart_item_free_delivery': () => Response.json(servidor.platoGratis),
    '/rpc/effective_max_change': () => Response.json(50),
    '/customer/checkout/quote': cotiza,
    '/customer/orders/attempts/': intento,
    '/public/orders/': seguimiento,
    '/customer/orders': crea,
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

describe('el total ya no es el que mostraba el botón', () => {
  it.each([
    ['la promo de lanzamiento', 'promo'],
    ['el envío gratis del plato', 'platoGratis'],
  ] as const)('%s se acaba con la pantalla abierta: no sale, se ve el nuevo y recién ahí se confirma', async (_nombre, cual) => {
    servidor[cual] = true
    const p = await abrirCheckout()
    expect(p.botones()).toContain('Confirmar pedido · S/ 20.00')

    servidor[cual] = false
    await p.tocar('Confirmar pedido')
    expect(servidor.envios).toEqual([])
    expect(p.aviso()).toBe(CAMBIO)
    expect(p.botones()).toContain('Confirmar pedido · S/ 22.00')
    expect(p.caja.textContent).not.toContain('GRATIS')
    expect(p.bolsa()).toBe(1)

    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(servidor.envios).toHaveLength(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it('si baja, también se avisa', async () => {
    const p = await abrirCheckout()
    servidor.platoGratis = true
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(servidor.envios).toEqual([])
    expect(p.aviso()).toBe('El total cambió a S/ 20.00. Revísalo y vuelve a confirmar.')
    expect(p.botones()).toContain('Confirmar pedido · S/ 20.00')
  })

  it('después de avisar, otra bolsa no vuelve a enseñar el envío gratis que ya no hay', async () => {
    servidor.promo = true
    const p = await abrirCheckout()
    servidor.promo = false
    await p.tocar('Confirmar pedido')
    await p.agregar()
    expect(p.botones()).toContain('Confirmar pedido · S/ 42.00')
  })

  it('en efectivo exacto, se paga el total nuevo', async () => {
    servidor.platoGratis = true
    const p = await abrirCheckout({ intent: 'pending_cash', cash: 'exact' })
    servidor.platoGratis = false
    await p.tocar('Confirmar pedido')
    expect(p.aviso()).toBe(CAMBIO)
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(servidor.envios.map((e) => e.cuerpo.cashPayingWith)).toEqual([22])
  })

  it('en efectivo con un monto que ya no alcanza: el botón pide corregirlo y no sale', async () => {
    servidor.platoGratis = true
    const p = await abrirCheckout({ intent: 'pending_cash', cash: 'custom', cashCustom: '21' })
    servidor.platoGratis = false
    await p.tocar('Confirmar pedido · S/ 20.00')
    expect(p.aviso()).toBe(CAMBIO)
    await p.tocar('Revisa con cuánto pagas')
    expect(p.aviso()).toBe('El monto debe cubrir el total (S/ 22.00).')
    expect(servidor.envios).toEqual([])
  })

  it('no se pudo calcular: no sale, se dice, y el siguiente toque sigue', async () => {
    const p = await abrirCheckout()
    red.responde['/customer/checkout/quote'] = () => Promise.reject(new TypeError('sin red'))
    await p.tocar('Confirmar pedido')
    expect(servidor.envios).toEqual([])
    expect(p.aviso()).toBe('No pudimos calcular tu pedido. Inténtalo de nuevo.')

    red.responde['/customer/checkout/quote'] = cotiza
    await p.tocar('Confirmar pedido')
    expect(servidor.envios).toHaveLength(1)
  })

  it('el servidor no quiso calcularlo: se lee su motivo', async () => {
    const p = await abrirCheckout()
    const motivo = 'Hay platos de tu bolsa que ya no están disponibles.'
    red.responde['/customer/checkout/quote'] = () => problema(422, 'validation_error', motivo)
    await p.tocar('Confirmar pedido')
    expect(servidor.envios).toEqual([])
    expect(p.aviso()).toBe(motivo)
  })

  it('entra otra cuenta mientras se calcula: no sale nada', async () => {
    const p = await abrirCheckout()
    const calculo = pausa<Response>()
    red.responde['/customer/checkout/quote'] = () => calculo.espera
    await p.tocar('Confirmar pedido')
    entra('cliente-b')
    calculo.soltar(cotiza(new URL('http://x'), { body: '{"items":[{"quantity":1}]}' }))
    await p.espera()
    expect(servidor.envios).toEqual([])
    expect(p.aviso()).toBe('No se envió: entró otra cuenta. Entra con la tuya.')
  })
})

describe('el total cambia después de cotizar, al crear el pedido', () => {
  it('manda el total que se vio, tal cual lo dio la cotización', async () => {
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(servidor.envios.map((e) => e.cuerpo.expectedTotal)).toEqual(['22.00'])
  })

  it.each([
    ['sube', true, 'S/ 20.00', '22.00'],
    ['baja', false, 'S/ 22.00', '20.00'],
  ])('%s: no se crea ni se reenvía solo; se ve el nuevo y otro toque lo confirma', async (_n, antes, viejo, nuevo) => {
    servidor.platoGratis = antes
    const p = await abrirCheckout()
    servidor.antesDeCrear = () => {
      servidor.platoGratis = !antes
    }
    await p.tocar(`Confirmar pedido · ${viejo}`)
    expect(servidor.envios).toHaveLength(1)
    expect(servidor.pedidos.size).toBe(0)
    expect(p.aviso()).toBe(`El total cambió a S/ ${nuevo}. Revísalo y vuelve a confirmar.`)
    expect(p.botones()).toContain(`Confirmar pedido · S/ ${nuevo}`)
    expect(p.bolsa()).toBe(1)
    await p.espera()
    expect(servidor.envios).toHaveLength(1)

    await p.tocar(`Confirmar pedido · S/ ${nuevo}`)
    expect(servidor.envios.map((e) => e.cuerpo.expectedTotal).at(-1)).toBe(nuevo)
    // El rechazo no gastó la clave.
    expect(new Set(servidor.envios.map((e) => e.clave)).size).toBe(1)
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it.each([
    ['prepay_required', 'Pago adelantado requerido para primer pedido.'],
    ['cash_amount_invalid', 'El monto con el que pagas no cubre el total.'],
  ])('%s porque cambió el precio: también se vuelve a cotizar', async (reason, detail) => {
    servidor.platoGratis = true
    const p = await abrirCheckout({ intent: 'pending_cash', cash: 'exact' })
    red.responde['/customer/orders'] = () => {
      servidor.platoGratis = false
      return problema(422, 'validation_error', detail, reason)
    }
    await p.tocar('Confirmar pedido · S/ 20.00')
    expect(p.aviso()).toBe(CAMBIO)
    expect(p.botones()).toContain('Confirmar pedido · S/ 22.00')
    expect(cambios().filter((l) => l.endsWith('/customer/orders'))).toHaveLength(1)
  })

  it.each([
    ['el total es el mismo', () => cotiza],
    ['no se pudo cotizar', () => () => Promise.reject(new TypeError('sin red'))],
  ])('%s: se lee el motivo del servidor y no se envía solo', async (_n, despues) => {
    const detail = 'Pago adelantado requerido para primer pedido.'
    const p = await abrirCheckout()
    red.responde['/customer/orders'] = () => {
      red.responde['/customer/checkout/quote'] = despues()
      return problema(422, 'validation_error', detail, 'prepay_required')
    }
    await p.tocar('Confirmar pedido')
    expect(p.aviso()).toBe(detail)
    expect(cambios().filter((l) => l.endsWith('/customer/orders'))).toHaveLength(1)
  })

  it.each([
    ['la cotización sigue dando el mismo', () => cotiza],
    ['no se pudo cotizar', () => () => Promise.reject(new TypeError('sin red'))],
  ])('total_changed y %s: no se nombra un total que el botón no enseña', async (_n, despues) => {
    const p = await abrirCheckout()
    red.responde['/customer/orders'] = () => {
      red.responde['/customer/checkout/quote'] = despues()
      const detail =
        'El total de tu pedido cambió: ahora es S/ 25.00. Revísalo y vuelve a confirmar.'
      return problema(409, 'conflict', detail, 'total_changed')
    }
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(p.aviso()).toBe('No pudimos calcular tu pedido. Inténtalo de nuevo.')
    expect(p.botones()).toContain('Confirmar pedido · S/ 22.00')
    expect(cambios().filter((l) => l.endsWith('/customer/orders'))).toHaveLength(1)
  })

  it('entra otra cuenta justo al volver a cotizar: no se cotiza a su nombre y se dice', async () => {
    const p = await abrirCheckout()
    red.responde['/customer/orders'] = () => {
      entra('cliente-b')
      return problema(409, 'conflict', 'El total de tu pedido cambió.', 'total_changed')
    }
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(p.caja.textContent).toContain('No se envió: entró otra cuenta. Entra con la tuya.')
    expect(p.caja.textContent).toContain('Cambiar de cuenta')
    expect(p.caja.textContent).not.toContain('No pudimos calcular')
    expect(cambios().filter((l) => /^cliente-b.*(quote|orders)/.test(l))).toEqual([])
  })

  it('con un envío anterior sin respuesta: el rechazo no gasta su clave', async () => {
    servidor.platoGratis = true
    servidor.sinLlegar = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido · S/ 20.00')
    expect(p.aviso()).toBe(NO_SE_SABE)
    servidor.sinLlegar = false
    servidor.antesDeCrear = () => {
      servidor.platoGratis = false
    }
    await p.tocar('Confirmar pedido · S/ 20.00')
    expect(p.aviso()).toBe(CAMBIO)
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(new Set(servidor.envios.map((e) => e.clave)).size).toBe(1)
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it.each([
    ['la API lo encuentra', false],
    ['una API sin esa ruta', true],
  ])('se creó, se perdió la respuesta y cambió el precio (%s): la misma clave abre ese pedido', async (_n, sinRuta) => {
    if (sinRuta) red.responde['/customer/orders/attempts/'] = () => problema(404, 'not_found', 'x')
    servidor.pierdeRespuesta = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido · S/ 22.00')
    servidor.pierdeRespuesta = false
    servidor.antesDeCrear = () => {
      servidor.platoGratis = true
    }
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.aviso()).toBeNull()
  })
})

describe('el reintento de un envío que no se sabe si llegó', () => {
  it('sí se había creado y gastó la promo: se abre ese, sin aviso de total ni otro pedido', async () => {
    servidor.promo = true
    servidor.pierdeRespuesta = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido · S/ 20.00')
    expect(p.aviso()).toBe(NO_SE_SABE)
    expect(servidor.pedidos.size).toBe(1)

    servidor.pierdeRespuesta = false
    await p.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
  })

  it('no había llegado: sale una vez, con la misma clave', async () => {
    servidor.sinLlegar = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    servidor.sinLlegar = false
    await p.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(new Set(servidor.envios.map((e) => e.clave)).size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it('no había llegado y el total cambió: se avisa y luego sale una vez', async () => {
    servidor.platoGratis = true
    servidor.sinLlegar = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    Object.assign(servidor, { sinLlegar: false, platoGratis: false })
    await p.tocar('Confirmar pedido')
    expect(p.aviso()).toBe(CAMBIO)
    expect(servidor.pedidos.size).toBe(0)
    await p.tocar('Confirmar pedido · S/ 22.00')
    expect(servidor.pedidos.size).toBe(1)
  })

  it('sí se había creado y cambió la bolsa: se abre ese y lo nuevo se queda en la bolsa', async () => {
    servidor.pierdeRespuesta = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    await p.agregar()
    await p.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(2)
  })

  it('el primero llega mientras se manda el segundo: la clave repetida abre el que hay, no crea otro', async () => {
    servidor.sinLlegar = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    const clave = servidor.envios[0]?.clave ?? ''
    servidor.sinLlegar = false
    // Llega justo después de averiguar que no estaba.
    red.responde['/customer/checkout/quote'] = (url, init) => {
      servidor.pedidos.set(clave, { cuerpo: 'el primero', shortId: 'PRIMERO1' })
      return cotiza(url, init)
    }
    await p.tocar('Confirmar pedido')
    expect([...servidor.pedidos.keys()]).toEqual([clave])
    expect(ir.replace.mock.calls).toEqual([['/pedido/PRIMERO1']])
  })

  it('no se puede averiguar: no se manda otro', async () => {
    servidor.pierdeRespuesta = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    red.responde['/customer/orders/attempts/'] = () =>
      Response.json({ data: { state: 'unknown', order: null } })
    await p.tocar('Confirmar pedido')
    expect(servidor.envios).toHaveLength(1)
    expect(p.aviso()).toBe(NO_SE_SABE)
  })
})

/** La misma página otra vez, con lo que dejó guardado el navegador. */
async function recargar() {
  cerrar()
  cerrar = () => {}
  return abrirCheckout(undefined, true)
}

describe('el envío sin respuesta, después de recargar', () => {
  it('sí se había creado: el siguiente toque abre ese y vacía la bolsa', async () => {
    servidor.pierdeRespuesta = true
    await (await abrirCheckout()).tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    const p = await recargar()
    expect(p.bolsa()).toBe(1)
    await p.tocar('Confirmar pedido')
    expect(servidor.envios).toHaveLength(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
  })

  it('se recargó con la petición en camino: tampoco sale otro', async () => {
    const respuesta = pausa<Response>()
    red.responde['/customer/orders'] = (url, init) => {
      void crea(url, init)
      return respuesta.espera
    }
    await (await abrirCheckout()).tocar('Confirmar pedido')
    const p = await recargar()
    red.responde['/customer/orders'] = crea
    await p.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it('no había llegado: sale una vez, con la clave de antes', async () => {
    servidor.sinLlegar = true
    await (await abrirCheckout()).tocar('Confirmar pedido')
    servidor.sinLlegar = false
    await (await recargar()).tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(new Set(servidor.envios.map((e) => e.clave)).size).toBe(1)
  })

  it('después de aclararse, el pedido siguiente es otro', async () => {
    servidor.pierdeRespuesta = true
    await (await abrirCheckout()).tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    await (await recargar()).tocar('Confirmar pedido')
    cerrar()
    await (await abrirCheckout()).tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(2)
  })

  it('a la hora ya no cuenta: quien pide otra vez hace otro pedido', async () => {
    servidor.pierdeRespuesta = true
    await (await abrirCheckout()).tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(ahora + 31 * 60_000)
    await (await recargar()).tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(2)
  })

  it('el servidor dijo que no: no queda nada pendiente', async () => {
    red.responde['/customer/orders'] = () => problema(422, 'validation_error', 'Está cerrado')
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    expect(p.aviso()).toBe('Está cerrado')
    expect(localStorage.getItem(PENDIENTE)).toBeNull()
  })
})

/** Cada lectura del GPS es distinta, así que cada toque manda otro cuerpo. */
function gpsQueSeMueve() {
  let metros = 10
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (ok: (p: unknown) => void) => {
        metros += 1
        ok({
          coords: { latitude: -9.17, longitude: -78.28, accuracy: metros },
          timestamp: Date.now(),
        })
      },
    },
  })
}
const claves = () => new Set(servidor.envios.map((e) => e.clave)).size

/** La respuesta de un envío se pierde y, cuando vuelve la señal, se toca otra vez. */
async function perderYVolver(
  corte: 'pierdeRespuesta' | 'sinLlegar',
  recarga: boolean,
  entretanto: (p: Awaited<ReturnType<typeof abrirCheckout>>) => void | Promise<void> = () => {},
) {
  servidor[corte] = true
  const p = await abrirCheckout()
  await p.tocar('Confirmar pedido')
  expect(p.aviso()).toBe(NO_SE_SABE)
  servidor[corte] = false
  await entretanto(p)
  const luego = recarga ? await recargar() : p
  await luego.tocar('Confirmar pedido')
  return luego
}

describe.each([
  ['en la misma pestaña', false],
  ['tras recargar', true],
])('la respuesta se perdió, %s', (_donde, recarga) => {
  beforeEach(gpsQueSeMueve)

  it('sí se había creado: se abre ese, no sale otro', async () => {
    const p = await perderYVolver('pierdeRespuesta', recarga)
    expect(servidor.pedidos.size).toBe(1)
    expect(servidor.envios).toHaveLength(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
  })

  it('no se había creado: sale una vez, con la misma clave', async () => {
    await perderYVolver('sinLlegar', recarga)
    expect(servidor.pedidos.size).toBe(1)
    expect(claves()).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it('no se había creado y pidió otra cosa: se abre el nuevo y su bolsa se vacía', async () => {
    const p = await perderYVolver('sinLlegar', recarga, (q) => q.agregar())
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
    expect(localStorage.getItem(PENDIENTE)).toBeNull()
  })

  it.each([
    'delivered',
    'cancelled',
  ])('el de antes ya terminó (%s): este toque es otro pedido', async (estado) => {
    await perderYVolver('pierdeRespuesta', recarga, () => {
      servidor.estado = { PEDIDO01: estado }
    })
    expect(servidor.pedidos.size).toBe(2)
    expect(claves()).toBe(2)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO02']])
  })

  it('falla una vez la lectura de cómo va: ni se abre ni sale otro, y el toque siguiente lo abre', async () => {
    const p = await perderYVolver('pierdeRespuesta', recarga, () => {
      red.responde['/public/orders/'] = () => new Response('', { status: 503 })
    })
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace).not.toHaveBeenCalled()
    expect(p.bolsa()).toBe(1)
    expect(p.aviso()).toBe(NO_SE_SABE)

    red.responde['/public/orders/'] = seguimiento
    await p.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
  })

  it('el 2xx del segundo llega y falla la lectura de cómo va: se abre y se vacía su bolsa', async () => {
    const p = await perderYVolver('sinLlegar', recarga, async (q) => {
      await q.agregar()
      red.responde['/public/orders/'] = () => new Response('', { status: 503 })
    })
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
  })

  describe('contra una API sin la ruta de buscar un envío', () => {
    beforeEach(() => {
      // La página de Next, no un error de la API.
      red.responde['/customer/orders/attempts/'] = () => new Response('<html>', { status: 404 })
    })

    it('sí se había creado: se le dice y va a sus pedidos; lo que confirme después es otro', async () => {
      const p = await perderYVolver('pierdeRespuesta', recarga)
      expect(servidor.pedidos.size).toBe(1)
      expect(claves()).toBe(1)
      expect(p.aviso()).toBe(SI_SE_ENVIO)
      expect(p.botones().some((b) => b.includes('Confirmar pedido'))).toBe(false)
      expect(p.bolsa()).toBe(1)

      await p.tocar('Ver mis pedidos')
      expect(ir.replace.mock.calls).toEqual([['/pedidos']])
      expect(p.bolsa()).toBe(0)
      expect(localStorage.getItem(PENDIENTE)).toBeNull()

      cerrar()
      await (await abrirCheckout()).tocar('Confirmar pedido')
      expect(servidor.pedidos.size).toBe(2)
    })

    it('sí se había creado y cambió la bolsa: al ir a sus pedidos, lo nuevo se queda', async () => {
      const p = await perderYVolver('pierdeRespuesta', recarga, (q) => q.agregar())
      expect(p.aviso()).toBe(SI_SE_ENVIO)
      await p.tocar('Ver mis pedidos')
      expect(servidor.pedidos.size).toBe(1)
      expect(p.bolsa()).toBe(2)
    })

    it('no se había creado: sale una vez, con la misma clave', async () => {
      await perderYVolver('sinLlegar', recarga)
      expect(servidor.pedidos.size).toBe(1)
      expect(claves()).toBe(1)
      expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    })

    it('el reintento recibe un rechazo: la clave sigue y no sale otro', async () => {
      const p = await perderYVolver('pierdeRespuesta', recarga, () => {
        red.responde['/customer/orders'] = () => problema(401, 'unauthorized', 'Vuelve a entrar')
      })
      expect(p.aviso()).toBe('Vuelve a entrar')
      red.responde['/customer/orders'] = crea
      await p.tocar('Confirmar pedido')
      expect(servidor.pedidos.size).toBe(1)
      expect(p.aviso()).toBe(SI_SE_ENVIO)
    })
  })
})

it('en el aparato no queda nada de la persona ni de lo que pidió', async () => {
  servidor.sinLlegar = true
  const p = await abrirCheckout()
  const antes = new Set(Object.keys(localStorage))
  await p.tocar('Confirmar pedido')
  expect(Object.keys(localStorage).filter((k) => !antes.has(k))).toEqual([PENDIENTE])
  const guardado = localStorage.getItem(PENDIENTE) ?? ''
  expect(JSON.parse(guardado)['cliente-a']).toEqual({
    key: expect.any(String),
    sends: [{ bag: expect.any(String), at: expect.any(Number) }],
  })
  for (const dato of ['Ana', '987654321', 'Jr. Lima', 'parque', '-9.17', '-78.28', 'plato-1']) {
    expect(guardado).not.toContain(dato)
  }
})

it('si la API ya dice el estado, no se pregunta por otra ruta', async () => {
  servidor.pierdeRespuesta = true
  const p = await abrirCheckout()
  await p.tocar('Confirmar pedido')
  servidor.pierdeRespuesta = false
  red.responde['/customer/orders/attempts/'] = () =>
    Response.json({
      data: { state: 'created', order: { id: 'o1', shortId: 'PEDIDO01', status: 'cancelled' } },
    })
  red.responde['/public/orders/'] = () => new Response('', { status: 503 })
  await p.tocar('Confirmar pedido')
  expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO02']])
  expect(red.llegaron.some((l) => l.includes('/public/orders/'))).toBe(false)
})

describe('salir de la cuenta con un envío sin respuesta', () => {
  it.each([
    ['este aparato', 'signOutDevice'],
    ['todos', 'signOutEverywhereDevice'],
  ] as const)('sí se había creado; sale (%s), vuelve a entrar y confirma: se abre ese, no sale otro', async (_n, salir) => {
    servidor.pierdeRespuesta = true
    await (await abrirCheckout()).tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    expect(await (await import('@/lib/sign-out'))[salir]('cliente-a')).toBe('ok')

    entra('cliente-a')
    const p = await recargar()
    await p.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
    expect(p.bolsa()).toBe(0)
  })
})

describe('dos bolsas con la misma clave y ninguna tuvo respuesta', () => {
  const SI_LLEGO = 'Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?'
  const OTRO = 'Ya revisé, hacer este pedido'

  async function perderDos() {
    servidor.sinLlegar = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    Object.assign(servidor, { sinLlegar: false, pierdeRespuesta: true })
    await p.agregar()
    await p.tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    expect(servidor.pedidos.size).toBe(1)
    return p
  }

  it('no se abre ni se vacía nada, y confirmar otra vez no crea otro aunque recargue o vaya a sus pedidos', async () => {
    let p = await perderDos()
    for (let vez = 0; vez < 2; vez += 1) {
      await p.tocar('Confirmar pedido')
      expect(p.aviso()).toBe(SI_LLEGO)
      expect(p.botones().some((b) => b.includes('Confirmar pedido'))).toBe(false)
      await p.tocar('Ver mis pedidos')
      expect(ir.replace.mock.calls.at(-1)).toEqual(['/pedidos'])
      expect(p.bolsa()).toBe(2)
      p = await recargar()
    }
    expect(servidor.pedidos.size).toBe(1)
    expect(servidor.envios).toHaveLength(2)
  })

  it('otro sale solo si la persona dice que lo quiere', async () => {
    const p = await perderDos()
    await p.tocar('Confirmar pedido')
    await p.tocar(OTRO)
    expect(servidor.pedidos.size).toBe(2)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO02']])
    expect(p.bolsa()).toBe(0)
    expect(localStorage.getItem(PENDIENTE)).toBeNull()
  })

  it('contra una API sin la ruta: lo mismo', async () => {
    red.responde['/customer/orders/attempts/'] = () => new Response('<html>', { status: 404 })
    const p = await perderDos()
    await p.agregar()
    await p.tocar('Confirmar pedido')
    expect(p.aviso()).toBe(SI_LLEGO)
    await p.tocar('Ver mis pedidos')
    expect(p.bolsa()).toBe(3)
    await (await recargar()).tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
  })
})

describe('dos pestañas', () => {
  it('a una le dicen que no mientras la otra se queda sin respuesta: la otra no manda otro', async () => {
    red.responde['/customer/orders/attempts/'] = () => new Response('<html>', { status: 404 })
    const respuesta = pausa<Response>()
    red.responde['/customer/orders'] = () => respuesta.espera
    const una = await abrirCheckout()
    const cerrarUna = cerrar
    await una.tocar('Confirmar pedido')

    red.responde['/customer/orders'] = crea
    servidor.pierdeRespuesta = true
    const otra = await abrirCheckout(undefined, true)
    await otra.tocar('Confirmar pedido')
    expect(otra.aviso()).toBe(NO_SE_SABE)
    servidor.pierdeRespuesta = false

    respuesta.soltar(problema(422, 'validation_error', 'Está cerrado'))
    await una.espera()
    expect(una.aviso()).toBe('Está cerrado')
    cerrarUna()

    await (await recargar()).tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
  })

  it('la otra ya abrió el pedido: esta, que se quedó con la duda, no lo repite', async () => {
    servidor.pierdeRespuesta = true
    const una = await abrirCheckout()
    const cerrarUna = cerrar
    await una.tocar('Confirmar pedido')
    servidor.pierdeRespuesta = false
    await (await abrirCheckout(undefined, true)).tocar('Confirmar pedido')
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])

    await una.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(una.aviso()).toBe('Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?')
    cerrarUna()
  })
})

it('ya hay un pedido activo ahí: se dice, y lo único que queda es ir a verlo, con la bolsa como está', async () => {
  const ACTIVO =
    'Ya tienes un pedido activo en este restaurante. Espera a que termine antes de hacer uno nuevo.'
  red.responde['/customer/orders'] = () => problema(422, 'validation_error', ACTIVO)
  const p = await abrirCheckout()
  await p.tocar('Confirmar pedido')
  expect(p.aviso()).toBe(ACTIVO)
  expect(p.botones().some((b) => b.includes('Confirmar pedido'))).toBe(false)
  await p.tocar('Ver mis pedidos')
  expect(ir.replace.mock.calls).toEqual([['/pedidos']])
  expect(p.bolsa()).toBe(1)
})

describe('un envío sin respuesta y entra otra cuenta', () => {
  const NO_SE_SABE_DE_A = 'No sabemos si tu pedido anterior llegó'

  it.each([
    ['sí había llegado', 'pierdeRespuesta', 1],
    ['no había llegado', 'sinLlegar', 2],
  ] as const)('%s: no se afirma nada, y al volver A no se duplica', async (_n, corte, envios) => {
    servidor[corte] = true
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    servidor[corte] = false
    entra('cliente-b')
    await p.tocar('Confirmar pedido')
    expect(p.aviso()).toBe(NO_SE_SABE_DE_A)
    expect(p.botones().some((b) => b.includes('Confirmar pedido'))).toBe(false)
    await p.tocar('Cambiar de cuenta')
    expect(ir.replace.mock.calls).toEqual([['/entrar?next=%2Fcheckout']])

    ir.replace.mockClear()
    entra('cliente-a')
    const deNuevo = await recargar()
    await deNuevo.tocar('Confirmar pedido')
    expect(servidor.pedidos.size).toBe(1)
    expect(servidor.envios).toHaveLength(envios)
    expect(new Set(servidor.envios.map((e) => e.clave)).size).toBe(1)
    expect(ir.replace.mock.calls).toEqual([['/pedido/PEDIDO01']])
  })

  it('B entra con la petición en camino y se corta: tampoco se afirma', async () => {
    const respuesta = pausa<Response>()
    red.responde['/customer/orders'] = () => respuesta.espera
    const p = await abrirCheckout()
    await p.tocar('Confirmar pedido')
    entra('cliente-b')
    respuesta.soltar(new Response('', { status: 503 }))
    await p.espera()
    expect(p.aviso()).toBe(NO_SE_SABE_DE_A)
  })

  it('la duda de A no es de B: el suyo sale con otra clave', async () => {
    servidor.sinLlegar = true
    await (await abrirCheckout()).tocar('Confirmar pedido')
    servidor.sinLlegar = false
    entra('cliente-b')
    await (await recargar()).tocar('Confirmar pedido')
    expect(new Set(servidor.envios.map((e) => e.clave)).size).toBe(2)
  })
})
