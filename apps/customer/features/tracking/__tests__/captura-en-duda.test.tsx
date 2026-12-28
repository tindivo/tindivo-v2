// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cambios,
  entra,
  montarNavegador,
  pausa,
  red,
  reposar,
  sinSesion,
} from '@/lib/__tests__/navegador'

/**
 * La captura del pago adelantado cuya respuesta se pierde, con la pantalla del pedido entera: quien tocó enviarla quizá ya
 * transfirió, y nada de la pantalla puede volver a pedirle que pague.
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
vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/pedido/ABCD2345',
}))
vi.mock('@tindivo/images', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tindivo/images')>()),
  compressImage: async (f: File) => f,
}))
// Fuera de lo que se prueba, y piden cosas que jsdom no tiene.
vi.mock('@/components/push-permission-sheet', () => ({ PushPermissionSheet: () => null }))
vi.mock('@/features/tracking/components/tracking-alert-channel', () => ({
  TrackingAlertChannel: () => null,
}))

const CORTO = 'ABCD2345'
const PEDIDO = '11111111-1111-4111-8111-111111111111'
const NUMERO = '999888777'
const EN_PORTADA = {
  shortId: CORTO,
  status: 'awaiting_payment',
  businessId: 'b',
  createdAt: new Date().toISOString(),
  proofUrl: null as string | null,
}
const NO_PAGUE = 'Todavía no pagué'
const YA_NO = 'Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.'

/** Lo que diría el servidor del pedido. */
let pedido: Record<string, unknown>
const espera = (proofAttempt = 0) => ({
  shortId: CORTO,
  orderNumber: 1,
  businessName: 'La Florencia',
  status: 'awaiting_payment',
  deliveryMethod: 'delivery',
  paymentIntent: 'prepaid',
  cancelReason: null,
  estimatedReadyAt: null,
  driverName: null,
  amount: 50,
  deliveryFee: 3,
  total: 53,
  awaitingPaymentAt: new Date().toISOString(),
  paymentMinutes: 15,
  proofAttempt,
  proofUrl: null,
  items: [],
})

/** Cuánto adelanta la hora del celular a la del servidor, en minutos. Negativo: atrasa. */
let adelanto = 0
/** La hora del servidor. */
const enServidor = () => Date.now() - adelanto * 60_000
const DETALLE = `/customer/orders/${PEDIDO}`
/** Lo que contesta `GET /customer/orders/{id}`: el plazo, contado con la hora del servidor (`current-wait.ts`). */
function detalle(): Record<string, unknown> {
  const { status, proofAttempt, awaitingPaymentAt, paymentMinutes } = pedido as ReturnType<
    typeof espera
  >
  const vence = Date.parse(awaitingPaymentAt) + paymentMinutes * 60_000
  const quedan = Math.max(0, Math.ceil((vence - enServidor()) / 1000))
  const currentWait =
    status === 'awaiting_payment' && awaitingPaymentAt
      ? { kind: 'payment', totalMinutes: paymentMinutes, remainingSeconds: quedan }
      : null
  return { id: PEDIDO, status, proofAttempt, currentWait }
}
const contesta = (data: unknown) => Response.json({ data })

let cerrar: Array<() => void> = []
/** Otra pestaña, o la misma tras recargar: módulos y React nuevos sobre las mismas cookies. */
async function abrir() {
  vi.resetModules()
  const { act, Suspense } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: TrackingPage } = await import('@/app/pedido/[shortId]/page')
  const caja = document.createElement('div')
  document.body.append(caja)
  const raiz = createRoot(caja)
  const params = Promise.resolve({ shortId: CORTO })
  await act(async () => {
    raiz.render(
      <Suspense>
        <TrackingPage params={params} />
      </Suspense>,
    )
    await reposar(60)
  })
  const cierra = () => {
    act(() => raiz.unmount())
    caja.remove()
  }
  cerrar.push(cierra)
  const boton = (texto: string) =>
    [...caja.querySelectorAll('button')].find((b) => b.textContent?.trim() === texto)
  return {
    texto: () => caja.textContent ?? '',
    boton,
    cerrar: () => {
      cerrar = cerrar.filter((c) => c !== cierra)
      cierra()
    },
    /** Vuelve a la pestaña: lee el pedido otra vez. */
    volver: () =>
      act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
        await reposar(60)
      }),
    foto: () => caja.querySelector('img[alt="Vista previa"]') !== null,
    agrandarQr: () =>
      act(async () => {
        const imagen = caja.querySelector('img[src*="qr-la-florencia"]')
        ;(imagen?.closest('button') as HTMLButtonElement).click()
        await reposar(30)
      }),
    pasa: (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))),
    descansa: (ms = 60) => act(async () => void (await reposar(ms))),
    tocar: (texto: string) =>
      act(async () => {
        const b = boton(texto)
        if (!b) throw new Error(`no hay botón «${texto}»: ${caja.textContent}`)
        b.click()
        await reposar(60)
      }),
    elegir: (tipo = 'image/png') =>
      act(async () => {
        const campo = caja.querySelector('input[type=file]') as HTMLInputElement
        Object.defineProperty(campo, 'files', {
          configurable: true,
          value: [new File(['yape'], 'yape', { type: tipo })],
        })
        campo.dispatchEvent(new Event('change', { bubbles: true }))
        await reposar(30)
      }),
  }
}
type Pestana = Awaited<ReturnType<typeof abrir>>

/** Nada en la pantalla enseña a quién pagar ni manda pagar. */
function noMandaPagar(p: Pestana) {
  for (const orden of [
    NUMERO,
    'Transfiere exacto',
    'Paga ahora',
    'te toca pagar',
    'Realiza tu pago',
    'Tiempo para pagar',
    'Pagas tú',
    'Ya puedes pagar',
  ]) {
    expect(p.texto()).not.toContain(orden)
  }
}
const subidas = () => cambios().filter((l) => l.includes('/storage/v1/object/payment-proofs/'))
/** La ruta de la última captura que subió este aparato. */
const miRuta = () => subidas().at(-1)?.split('/payment-proofs/')[1] ?? 'ninguna'
/** El servidor conserva la captura que rechazó. */
const rechazada = (proofUrl: string) => ({ ...espera(1), proofUrl })
const AJENA = `cliente-a/${PEDIDO}/attempt-1-1700000000000.jpg`
const cuantas = (p: Pestana, texto: string) => p.texto().split(texto).length - 1
const confirmadas = () => cambios().filter((l) => l.includes('/prepay-proof'))
const CONFIRMAR = '/prepay-proof'
const SUBIR = '/storage/v1/object/payment-proofs/'
const sinRed = () => Promise.reject(new TypeError('Failed to fetch'))
const problema = (status: number, code: string) =>
  Response.json({ type: 'about:blank', title: code, status, code }, { status })

async function enviar(p: Pestana) {
  await p.elegir()
  await p.tocar('Enviar mi comprobante')
}

beforeEach(() => {
  montarNavegador()
  for (const c of document.cookie.split('; ')) {
    // biome-ignore lint/suspicious/noDocumentCookie: ahí queda la nota.
    document.cookie = `${c.split('=')[0]}=; path=/; max-age=0`
  }
  pedido = espera()
  const conTexto = URL as unknown as { createObjectURL: unknown; revokeObjectURL: unknown }
  conTexto.createObjectURL = () => 'blob:captura'
  conTexto.revokeObjectURL = () => {}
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
    [`/public/orders/${CORTO}`]: () => Response.json(pedido),
    '/rest/v1/orders': () => Response.json({ id: PEDIDO, customer_notes: null }),
    '/prepay-info': () =>
      Response.json({
        data: {
          businessName: 'La Florencia',
          yapeNumber: NUMERO,
          qrUrl: null,
          paymentQr: null,
          total: 53,
          status: 'awaiting_payment',
          hasProof: false,
          proofAttempt: pedido.proofAttempt,
          comprobantePrepagoUrl: null,
        },
      }),
    [CONFIRMAR]: () => Response.json({ data: { ok: true } }),
    [SUBIR]: () => Response.json({ Id: 'x', Key: 'x' }),
    // La última: las de arriba también empiezan así.
    [DETALLE]: () => contesta(detalle()),
  }
  adelanto = 0
  entra('cliente-a')
})
afterEach(async () => {
  for (const c of cerrar) c()
  cerrar = []
  await reposar()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('la captura cuya respuesta se pierde', () => {
  it('antes de enviarla se ve a quién pagar, como hasta hoy', async () => {
    const p = await abrir()
    await p.elegir()
    expect(p.texto()).toContain(NUMERO)
    expect(p.texto()).toContain('Paga ahora')
    expect(p.boton('Enviar mi comprobante')).toBeDefined()
    expect(p.boton(NO_PAGUE)).toBeUndefined()
  })

  it('no vuelve a mandar pagar, ni al recargar, y se puede enviar otra vez', async () => {
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    noMandaPagar(p)
    expect(p.texto()).toContain('No sabemos si llegó tu captura')
    expect(p.texto()).toContain(YA_NO)
    expect(cuantas(p, 'Escríbenos')).toBe(1)
    p.cerrar()

    const otra = await abrir()
    noMandaPagar(otra)
    expect(otra.texto()).toContain(YA_NO)
    red.responde[CONFIRMAR] = () => Response.json({ data: { ok: true } })
    await otra.elegir()
    noMandaPagar(otra)
    await otra.tocar('Enviar mi comprobante')
    expect(otra.texto()).toContain('Recibimos tu comprobante. El negocio lo está revisando.')
    noMandaPagar(otra)
  })

  it('tampoco lo piden el aviso de «ya puedes pagar» ni la tarjeta de la portada', async () => {
    pedido = { ...espera(), status: 'pending_acceptance' }
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    pedido = espera()
    document.dispatchEvent(new Event('visibilitychange'))
    await p.descansa()
    expect(p.texto()).toContain('Ya puedes pagar tu pedido')
    expect(await portada(EN_PORTADA)).toContain('Falta tu pago')
    await enviar(p)
    noMandaPagar(p)

    const despues = await portada(EN_PORTADA)
    expect(despues).toContain('Sube tu captura')
    expect(despues).not.toMatch(/Pagar|Falta tu pago|Pago pendiente/)
  })

  it('el reintento confirma la misma ruta y no sube la foto otra vez', async () => {
    red.responde[CONFIRMAR] = sinRed
    const cuerpos: string[] = []
    const real = globalThis.fetch
    vi.stubGlobal('fetch', async (u: string | URL, init?: RequestInit) => {
      if (String(u).includes(CONFIRMAR)) cuerpos.push(String(init?.body))
      return real(u, init)
    })
    const p = await abrir()
    await enviar(p)
    await p.tocar('Volver a enviar la captura')
    expect(cuerpos).toHaveLength(2)
    expect(cuerpos[1]).toBe(cuerpos[0])
    expect(cuerpos[0]).toContain(`cliente-a/${PEDIDO}/attempt-1-`)
    expect(subidas()).toHaveLength(1)
  })

  it('consta desde antes de la primera petición: cerrar a mitad de la subida también cuenta', async () => {
    const { espera: colgada, soltar } = pausa<Response>()
    red.responde[SUBIR] = () => colgada
    const p = await abrir()
    await enviar(p)
    expect(p.boton('Enviando…')).toBeDefined()
    noMandaPagar(p)
    expect(p.boton(NO_PAGUE)).toBeUndefined()
    expect(cuantas(p, 'Escríbenos')).toBe(1)
    p.cerrar()
    noMandaPagar(await abrir())
    soltar(Response.json({}))
  })

  it('si falla la subida lo dice, y si el archivo ya estaba, sigue y la confirma', async () => {
    red.responde[SUBIR] = sinRed
    const p = await abrir()
    await enviar(p)
    expect(p.texto()).toContain('No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.')
    expect(p.texto()).not.toContain('No sabemos si llegó')
    expect(confirmadas()).toHaveLength(0)
    noMandaPagar(p)
    // La primera sí se guardó: Storage contesta que esa ruta ya existe.
    red.responde[SUBIR] = () =>
      Response.json(
        { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' },
        { status: 400 },
      )
    await p.tocar('Volver a enviar la captura')
    expect(confirmadas()).toHaveLength(1)
    expect(p.texto()).toContain('Recibimos tu comprobante')
  })

  it('«Todavía no pagué» vuelve a enseñar cómo pagar, también tras recargar', async () => {
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    await p.tocar(NO_PAGUE)
    expect(p.texto()).toContain(NUMERO)
    expect(p.boton('Ya pagué · Subir captura')).toBeDefined()
    p.cerrar()
    expect((await abrir()).texto()).toContain(NUMERO)
  })
})

describe('lo que la cierra', () => {
  async function conDuda() {
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    return p
  }

  it('si la respuesta se perdió pero la captura llegó, la pantalla pasa sola a la revisión', async () => {
    red.responde[CONFIRMAR] = () => {
      pedido = { ...espera(1), status: 'validando', proofUrl: 'x/y.png' }
      return sinRed()
    }
    const p = await abrir()
    await enviar(p)
    expect(p.texto()).toContain('Verificando tu pago…')
    expect(p.texto()).not.toContain(NUMERO)
  })

  it('rechazada por el negocio: el segundo intento enseña cómo pagar y no arrastra la foto', async () => {
    const p = await conDuda()
    p.cerrar()
    pedido = rechazada(miRuta())
    const otra = await abrir()
    expect(otra.texto()).toContain('Tu comprobante no fue válido.')
    expect(otra.texto()).toContain(NUMERO)
    expect(otra.boton('Ya pagué · Subir captura')).toBeDefined()
    // Y la segunda, si se pierde, vuelve a esconderlo.
    await enviar(otra)
    noMandaPagar(otra)
    expect(otra.texto()).not.toContain('Tu comprobante no fue válido.')
  })

  it('409: el pedido ya no espera el pago; ni manda pagar ni ofrece otro envío', async () => {
    red.responde[CONFIRMAR] = () => problema(409, 'invalid_state_transition')
    const p = await abrir()
    await enviar(p)
    expect(p.texto()).toContain('Tu pedido ya no está esperando el pago.')
    noMandaPagar(p)
    expect(p.boton(NO_PAGUE)).toBeUndefined()
    expect(p.boton('Volver a enviar la captura')).toBeUndefined()
  })

  it('otra negativa del servidor no enseña el número, y el siguiente envío empieza de cero', async () => {
    red.responde[CONFIRMAR] = () => problema(422, 'validation_error')
    const p = await abrir()
    await enviar(p)
    expect(p.texto()).toContain('No pudimos enviar tu comprobante. Inténtalo de nuevo.')
    noMandaPagar(p)
    await p.tocar('Volver a enviar la captura')
    expect(subidas()).toHaveLength(2)
  })

  it('«Todavía no pagué» vuelve a enseñar a quién pagar si queda tiempo, diga lo que diga la hora del celular', async () => {
    const p = await conDuda()
    p.cerrar()
    adelanto = 20
    pedido = { ...espera(), awaitingPaymentAt: new Date(enServidor()).toISOString() }
    const otra = await abrir()
    noMandaPagar(otra)
    expect(otra.boton('Subir captura')).toBeDefined()
    await otra.tocar(NO_PAGUE)
    expect(otra.texto()).toContain(NUMERO)
    expect(otra.texto()).not.toContain('Se acabó el tiempo')
  })

  it('«Todavía no pagué» con el plazo vencido en el servidor: el aviso, y no a quién pagar', async () => {
    const p = await conDuda()
    p.cerrar()
    pedido = { ...espera(), awaitingPaymentAt: new Date(Date.now() - 16 * 60_000).toISOString() }
    const otra = await abrir()
    noMandaPagar(otra)
    await otra.tocar(NO_PAGUE)
    noMandaPagar(otra)
    expect(otra.texto()).toContain('Se acabó el tiempo para pagar')
  })

  it('rechazada con la pantalla abierta: se levanta sola, y la portada vuelve a «Falta tu pago»', async () => {
    const p = await conDuda()
    pedido = rechazada(miRuta())
    await p.volver()
    expect(p.texto()).toContain('Tu comprobante no fue válido.')
    expect(p.texto()).toContain(NUMERO)
    expect(p.foto()).toBe(false)
    expect(await portada({ ...EN_PORTADA, proofUrl: miRuta() })).toContain('Falta tu pago')
    expect(await portada({ ...EN_PORTADA, proofUrl: AJENA })).toContain('Sube tu captura')
  })
})

describe('el rechazo de la captura que envió otro aparato', () => {
  it('no levanta la duda de este: ni al recargar ni con la pantalla abierta', async () => {
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    pedido = rechazada(AJENA)
    await p.volver()
    noMandaPagar(p)
    expect(p.texto()).not.toContain('Tu comprobante no fue válido.')
    p.cerrar()
    const otra = await abrir()
    noMandaPagar(otra)
    // Lo que envíe ahora es el segundo intento, y la salida sigue ahí.
    await enviar(otra)
    expect(miRuta()).toContain('/attempt-2-')
    await otra.tocar(NO_PAGUE)
    expect(otra.texto()).toContain(NUMERO)
    expect(otra.texto()).toContain('Tu comprobante no fue válido.')
  })

  it('no interrumpe la subida en curso', async () => {
    const { espera: colgada, soltar } = pausa<Response>()
    red.responde[SUBIR] = () => colgada
    red.responde[CONFIRMAR] = () => problema(403, 'forbidden')
    const p = await abrir()
    await enviar(p)
    pedido = rechazada(AJENA)
    await p.volver()
    noMandaPagar(p)
    expect(p.boton('Enviando…')).toBeDefined()
    expect(p.foto()).toBe(true)
    soltar(Response.json({}))
    await p.descansa()
    noMandaPagar(p)
    expect(p.texto()).toContain('No pudimos enviar tu comprobante. Inténtalo de nuevo.')
    expect(p.foto()).toBe(true)
  })

  it('tras un 403 con la pantalla atrasada sigue en duda, y reenviar usa el intento que toca', async () => {
    red.responde[CONFIRMAR] = () => {
      pedido = rechazada(AJENA)
      return problema(403, 'forbidden')
    }
    const p = await abrir()
    await enviar(p)
    noMandaPagar(p)
    red.responde[CONFIRMAR] = () => Response.json({ data: { ok: true } })
    await p.tocar('Volver a enviar la captura')
    expect(miRuta()).toContain('/attempt-2-')
    expect(p.texto()).toContain('Recibimos tu comprobante')
  })

  it('un «ya no espera el pago» de antes del rechazo no deja la pantalla cerrada', async () => {
    red.responde[CONFIRMAR] = () => problema(409, 'invalid_state_transition')
    const p = await abrir()
    await enviar(p)
    pedido = rechazada(AJENA)
    await p.volver()
    noMandaPagar(p)
    expect(p.boton(NO_PAGUE)).toBeDefined()
    expect(p.boton('Volver a enviar la captura')).toBeDefined()
  })
})

describe('el rechazo de una foto cuando este aparato ya envió otra después', () => {
  /** La foto A se envió sin respuesta y el negocio la rechazó, pero esta pantalla aún no lo sabe. */
  async function conLaPrimeraRechazada() {
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    pedido = rechazada(miRuta())
    return p
  }
  const sigueEnDudaConSuFoto = (p: Pestana) => {
    noMandaPagar(p)
    expect(p.texto()).not.toContain('Tu comprobante no fue válido.')
    expect(p.foto()).toBe(true)
  }

  it('la segunda no sube: sigue en duda, con su foto, y al reenviarla es el segundo intento', async () => {
    const p = await conLaPrimeraRechazada()
    const primera = String(pedido.proofUrl)
    red.responde[SUBIR] = sinRed
    await enviar(p)
    sigueEnDudaConSuFoto(p)
    expect(await portada({ ...EN_PORTADA, proofUrl: primera })).toContain('Sube tu captura')
    red.responde[SUBIR] = () => Response.json({ Id: 'x', Key: 'x' })
    await p.tocar('Volver a enviar la captura')
    expect(miRuta()).toContain('/attempt-2-')
    // Y cuando la rechazada es la última, sí se levanta.
    expect(await portada({ ...EN_PORTADA, proofUrl: miRuta() })).toContain('Falta tu pago')
  })

  it('la segunda recibe un 403, con la hora del celular atrasada entre las dos: sigue en duda', async () => {
    const p = await conLaPrimeraRechazada()
    red.responde[CONFIRMAR] = () => problema(403, 'forbidden')
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(ahora - 3_600_000)
    await enviar(p)
    sigueEnDudaConSuFoto(p)
    p.cerrar()
    noMandaPagar(await abrir())
  })

  it('volver a anotar un envío viejo no lo pone por delante, y una nota vieja sin marcas deja la duda', async () => {
    vi.resetModules()
    const { isProofInDoubt, noteProof, readProofNote } = await import('@/lib/proof-note')
    for (const marca of ['1-20', '1-10', '1-20']) noteProof('cliente-a', CORTO, marca)
    const nota = readProofNote('cliente-a', CORTO)
    expect(isProofInDoubt(nota, 'u/o/attempt-1-20.jpg')).toBe(true)
    expect(isProofInDoubt(nota, 'u/o/attempt-1-10.jpg')).toBe(false)
    expect(isProofInDoubt('0', 'u/o/attempt-1-20.jpg')).toBe(true)
    expect(isProofInDoubt('0', null)).toBe(true)
  })
})

/** La tarjeta del pedido en la portada. */
async function portada(orden: typeof EN_PORTADA) {
  const { ActiveOrderBanner } = await import('@/features/catalog/components/active-order-banner')
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const caja = document.createElement('div')
  const raiz = createRoot(caja)
  await act(async () => raiz.render(<ActiveOrderBanner orders={[orden]} />))
  const texto = caja.textContent ?? ''
  act(() => raiz.unmount())
  return texto
}

describe('otras pestañas, otras cuentas y un navegador que no guarda', () => {
  it('la otra pestaña abierta deja de enseñar el número', async () => {
    const [a, b] = [await abrir(), await abrir()]
    expect(b.texto()).toContain(NUMERO)
    red.responde[CONFIRMAR] = sinRed
    await enviar(a)
    await b.descansa(1100)
    noMandaPagar(b)
  })

  it('mientras una envía, la otra dice «Enviando…» y no que no sabe si llegó', async () => {
    const [a, b] = [await abrir(), await abrir()]
    const { espera: colgada, soltar } = pausa<Response>()
    red.responde[SUBIR] = () => colgada
    red.responde[CONFIRMAR] = sinRed
    await enviar(a)
    await b.descansa(1100)
    noMandaPagar(b)
    expect(b.boton('Enviando…')).toBeDefined()
    expect(b.texto()).not.toContain('No sabemos si llegó')
    expect(b.boton(NO_PAGUE)).toBeUndefined()
    soltar(Response.json({}))
    await b.descansa(1100)
    expect(b.texto()).toContain('No sabemos si llegó tu captura')
    expect(b.boton(NO_PAGUE)).toBeDefined()
  })

  it('es por cuenta: vuelve a salir al entrar otra vez, y con la sesión de otra no se envía nada', async () => {
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    sinSesion()
    entra('cliente-b')
    // Entró otra persona en otra pestaña: esta sigue siendo la de quien envió.
    await p.descansa(1100)
    noMandaPagar(p)
    const antes = cambios().length
    await p.tocar('Volver a enviar la captura')
    expect(cambios()).toHaveLength(antes)
    expect(p.texto()).toContain('Debes iniciar sesión para subir el comprobante')
    p.cerrar()
    entra('cliente-a')
    noMandaPagar(await abrir())
  })

  it('con el almacenamiento lleno la nota sobrevive igual', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError')
    })
    red.responde[CONFIRMAR] = sinRed
    const p = await abrir()
    await enviar(p)
    p.cerrar()
    noMandaPagar(await abrir())
  })

  it('sin poder leer de quién es el pedido no se sube a una ruta mala, y se vuelve a leer sola', async () => {
    red.responde['/rest/v1/orders'] = sinRed
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setInterval', 'clearInterval'] })
    const p = await abrir()
    await enviar(p)
    expect(subidas()).toHaveLength(0)
    expect(p.texto()).toContain('revisa tu conexión')
    red.responde['/rest/v1/orders'] = () => Response.json({ id: PEDIDO, customer_notes: null })
    vi.advanceTimersByTime(8000)
    await p.descansa()
    await p.tocar('Volver a enviar la captura')
    expect(p.texto()).toContain('Recibimos tu comprobante')
    vi.useRealTimers()
  })
})

describe('se acabó el tiempo para pagar', () => {
  const YA_PAGUE = 'Si ya pagaste, escríbenos'
  const enlace = () =>
    [...document.querySelectorAll('a')].find((a) => a.textContent?.includes(YA_PAGUE))

  /** Los de Android: `prepay_expired_title` y `prepay_expired_body`. */
  const VENCIO = 'Se acabó el tiempo para pagarEstamos revisando en qué quedó tu pedido.'
  /** Con la hora del servidor. */
  const hace = (minutos: number) => new Date(enServidor() - minutos * 60_000).toISOString()
  /** Cada sondeo contesta en su momento, no todos al final. */
  const avanza = async (p: Pestana, ms: number) => {
    await p.pasa(ms)
    await p.descansa()
  }
  const qr = () => document.querySelectorAll('img[src*="qr-la-florencia"]').length

  function vencido(p: Pestana) {
    noMandaPagar(p)
    expect(p.texto()).toContain(VENCIO)
    expect(p.texto()).not.toMatch(/cobr|sin costo/i)
    expect(qr()).toBe(0)
    expect(cuantas(p, 'scríbenos')).toBe(1)
    expect(enlace()?.href).toContain(CORTO)
  }
  function sePuedePagar(p: Pestana) {
    expect(p.texto()).toContain(NUMERO)
    expect(p.texto()).toContain('Ahora te toca pagar')
    expect(p.texto()).not.toContain('Se acabó el tiempo')
    expect(enlace()).toBeUndefined()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date', 'performance'] })
    // Queda un minuto.
    pedido = { ...espera(), awaitingPaymentAt: hace(14) }
  })
  afterEach(() => vi.useRealTimers())

  it('al llegar a cero, sin recargar: ni número, ni QR, ni la orden de pagar; y así sigue', async () => {
    const paymentQr = {
      wallet: 'yape',
      accountNumber: NUMERO,
      accountName: 'La Florencia',
      qrUrl: 'https://x.test/qr-la-florencia.png',
    }
    red.responde['/prepay-info'] = () =>
      Response.json({
        data: { businessName: 'La Florencia', yapeNumber: NUMERO, paymentQr, total: 53 },
      })
    const p = await abrir()
    await avanza(p, 59_000)
    sePuedePagar(p)
    // Con el QR abierto en grande, que es como se escanea.
    await p.agrandarQr()
    expect(qr()).toBe(2)

    await avanza(p, 1_000)
    vencido(p)
    expect(p.boton('Ya pagué · Subir captura')).toBeUndefined()
    expect(p.texto()).not.toMatch(/subir/i)

    await avanza(p, 40_000)
    vencido(p)
  })

  it('abierto ya vencido, también sin saber a quién se paga', async () => {
    pedido = { ...espera(), awaitingPaymentAt: hace(16) }
    vencido(await abrir())
    cerrar.at(-1)?.()
    cerrar = []
    red.responde['/prepay-info'] = sinRed
    vencido(await abrir())
  })

  it('el aviso de «ya puedes pagar», que no se va solo, se retira', async () => {
    const esperando = pedido
    pedido = { ...pedido, status: 'pending_acceptance', pendingAcceptanceAt: hace(0) }
    const p = await abrir()
    pedido = esperando
    await p.volver()
    expect(p.texto()).toContain('Ya puedes pagar')
    await avanza(p, 60_000)
    vencido(p)
  })

  it('en el segundo intento tampoco se le pide intentar de nuevo', async () => {
    pedido = { ...rechazada(AJENA), awaitingPaymentAt: hace(14) }
    const p = await abrir()
    expect(p.texto()).toContain('Te queda 1 intento')
    await avanza(p, 60_000)
    vencido(p)
    expect(p.texto()).not.toMatch(/te queda|reintento/i)
  })

  it.each([
    ['da más minutos', () => ({ ...pedido, paymentMinutes: 30 })],
    ['vuelve a contar', () => ({ ...pedido, awaitingPaymentAt: hace(0) })],
  ])('si el servidor %s, se puede pagar otra vez, y vuelve a vencer', async (_n, cambio) => {
    const p = await abrir()
    await avanza(p, 60_000)
    vencido(p)
    pedido = cambio()
    await p.volver()
    sePuedePagar(p)
    await avanza(p, 15 * 60_000)
    vencido(p)
  })

  it('si el servidor lo cancela, dice que se canceló', async () => {
    const p = await abrir()
    await avanza(p, 60_000)
    vencido(p)
    pedido = { ...pedido, status: 'cancelled', cancelReason: 'prepay_timeout' }
    await avanza(p, 8_000)
    expect(p.texto()).toContain('no recibimos tu comprobante a tiempo')
    expect(p.texto()).not.toContain('Estamos revisando')
    expect(enlace()?.href).toContain(CORTO)
  })

  it('si el negocio ya tiene una captura, dice que la verifica', async () => {
    const p = await abrir()
    await avanza(p, 60_000)
    pedido = { ...pedido, status: 'validando', proofUrl: AJENA, validatingAt: hace(0) }
    await avanza(p, 8_000)
    expect(p.texto()).toContain('Verificando tu pago')
    expect(p.texto()).not.toContain('Se acabó el tiempo')
  })

  it('sin plazo no se inventa que venció', async () => {
    pedido = { ...pedido, awaitingPaymentAt: null }
    const p = await abrir()
    await avanza(p, 60 * 60_000)
    sePuedePagar(p)
  })

  it('con la captura ya elegida, vence y todavía se puede enviar', async () => {
    const p = await abrir()
    await p.elegir()
    await avanza(p, 60_000)
    vencido(p)
    expect(p.foto()).toBe(true)
    await p.tocar('Enviar mi comprobante')
    expect(confirmadas()).toHaveLength(1)
    expect(p.texto()).toContain('Recibimos tu comprobante')
    expect(p.texto()).not.toContain('Se acabó el tiempo')
  })

  it('vence con el envío en camino: sigue «Enviando…», y si se pierde se puede reintentar', async () => {
    const { espera: colgada, soltar } = pausa<Response>()
    red.responde[CONFIRMAR] = () => colgada
    const p = await abrir()
    await enviar(p)
    await avanza(p, 60_000)
    expect(p.boton('Enviando…')).toBeDefined()
    expect(p.texto()).not.toContain('Se acabó el tiempo')
    soltar(problema(500, 'internal'))
    await p.descansa()
    noMandaPagar(p)
    expect(p.texto()).toContain(YA_NO)
    expect(p.texto()).not.toContain('Se acabó el tiempo')
    expect(cuantas(p, 'Escríbenos')).toBe(1)
    red.responde[CONFIRMAR] = () => Response.json({ data: { ok: true } })
    await p.tocar('Volver a enviar la captura')
    expect(p.texto()).toContain('Recibimos tu comprobante')
  })

  describe('manda el servidor, no la hora del celular', () => {
    const lecturas = () => red.llegaron.filter((l) => l.endsWith(DETALLE)).length
    /** Sin el plazo del servidor es la pantalla de siempre: a quién pagar, y el reloj del celular. */
    function comoSiempre(p: Pestana) {
      expect(p.texto()).toContain(NUMERO)
      expect(p.texto()).toContain('Ahora te toca pagar')
      expect(p.texto()).not.toContain('Se acabó el tiempo')
      expect(p.boton('Ya pagué · Subir captura')).toBeDefined()
    }

    it.each([
      20, -20,
    ])('hora movida %i minutos: se paga hasta que vence de verdad', async (minutos) => {
      adelanto = minutos
      pedido = { ...espera(), awaitingPaymentAt: hace(5) }
      const p = await abrir()
      sePuedePagar(p)
      // La cuenta regresiva sale del mismo dato.
      expect(p.texto()).toContain('Tiempo para pagar10:00')
      await avanza(p, 9 * 60_000)
      sePuedePagar(p)
      expect(p.texto()).toContain('Tiempo para pagar1:00')
      expect(p.texto()).not.toContain('Procesando')
      await avanza(p, 60_000)
      vencido(p)
    })

    it.each([20, -20])('hora movida %i minutos y vencido: lo dice al abrir', async (minutos) => {
      adelanto = minutos
      pedido = { ...espera(), awaitingPaymentAt: hace(15) }
      vencido(await abrir())
    })

    it('cambiar la hora con la pantalla abierta no mueve el plazo', async () => {
      const p = await abrir()
      adelanto = 20
      vi.setSystemTime(Date.now() + 20 * 60_000)
      await avanza(p, 30_000)
      sePuedePagar(p)
      await avanza(p, 30_000)
      vencido(p)
    })

    it.each<[string, () => Promise<Response> | Response]>([
      ['no se pudo leer', sinRed],
      ['un 500', () => problema(500, 'internal')],
      ['sin plazo', () => contesta({ ...detalle(), currentWait: null })],
      ['una API sin ese dato', () => contesta({ status: 'awaiting_payment', proofAttempt: 0 })],
      [
        'el plazo es de otra cosa',
        () =>
          contesta({
            ...detalle(),
            currentWait: { kind: 'proof_review', totalMinutes: 10, remainingSeconds: 0 },
          }),
      ],
      ['es de otro intento', () => contesta({ ...detalle(), proofAttempt: 1 })],
    ])('%s: no se esconde cómo pagar, y en cuanto se sabe manda el servidor', async (_n, falla) => {
      const bien = red.responde[DETALLE]
      red.responde[DETALLE] = falla
      pedido = { ...espera(), awaitingPaymentAt: hace(16) }
      const p = await abrir()
      comoSiempre(p)
      expect(p.texto()).toContain('Procesando…')
      // Como antes: el pie no manda pagar y ofrece escribir.
      expect(p.texto()).not.toContain('Realiza tu pago')
      expect(enlace()?.href).toContain(CORTO)
      if (bien) red.responde[DETALLE] = bien
      await avanza(p, 8_000)
      vencido(p)
    })

    describe('el servidor confirma que ya no espera el pago y el seguimiento va atrás', () => {
      const FUERA = 'Tu pedido ya no está esperando el pago. Estamos actualizando su estado.'
      const QR = 'https://x.test/qr-la-florencia.png'
      const paymentQr = { wallet: 'yape', accountNumber: NUMERO, accountName: 'La F', qrUrl: QR }
      const cobro = (status?: string) => () =>
        contesta({ businessName: 'La Florencia', yapeNumber: NUMERO, paymentQr, total: 53, status })
      function retirado(p: Pestana) {
        noMandaPagar(p)
        expect(qr()).toBe(0)
        expect(p.texto()).toContain(FUERA)
        expect(p.texto()).not.toMatch(
          /subir|se acabó el tiempo|no pudimos|te queda|todavía no pagué/i,
        )
        expect(cuantas(p, 'scríbenos')).toBe(1)
      }
      beforeEach(() => {
        red.responde['/prepay-info'] = cobro('awaiting_payment')
      })

      it.each([
        ['validando', { proofAttempt: 0 }],
        ['validando', { proofAttempt: 1 }],
        ['cancelled', {}],
        ['confirmed', {}],
        ['delivered', {}],
      ])('%s %j: se retiran número, QR e instrucciones, y no reaparecen', async (status, cambio) => {
        const p = await abrir()
        sePuedePagar(p)
        await p.agrandarQr()
        const alDia = red.responde[DETALLE]
        red.responde[DETALLE] = () => contesta({ ...detalle(), status, ...cambio })
        await avanza(p, 8_000)
        retirado(p)
        // Ni si deja de contestar, ni si una respuesta vieja dice que espera, ni pasado el plazo; tampoco sin seguimiento.
        red.responde[DETALLE] = sinRed
        await avanza(p, 8_000)
        retirado(p)
        if (alDia) red.responde[DETALLE] = alDia
        red.responde[`/public/orders/${CORTO}`] = sinRed
        await avanza(p, 8_000)
        retirado(p)
        await avanza(p, 60_000)
        noMandaPagar(p)
        expect(qr()).toBe(0)
      })

      it('al abrir: no llega a enseñarse en cuanto contesta', async () => {
        red.responde[DETALLE] = () => contesta({ ...detalle(), status: 'validando' })
        retirado(await abrir())
      })

      it('lo dice la lectura de a quién se paga, y la otra no contesta', async () => {
        red.responde[DETALLE] = sinRed
        red.responde['/prepay-info'] = cobro('cancelled')
        const p = await abrir()
        retirado(p)
        red.responde['/prepay-info'] = sinRed
        await avanza(p, 8_000)
        retirado(p)
      })

      it('una respuesta de antes que llega tarde no lo trae de vuelta, ni una vieja tapa el turno siguiente', async () => {
        red.responde[DETALLE] = sinRed
        red.responde['/prepay-info'] = cobro('cancelled')
        const p = await abrir()
        retirado(p)
        red.responde['/prepay-info'] = cobro('awaiting_payment')
        await avanza(p, 8_000)
        retirado(p)

        pedido = { ...rechazada(AJENA), awaitingPaymentAt: hace(0) }
        await avanza(p, 8_000)
        expect(p.texto()).toContain(NUMERO)
        expect(p.texto()).not.toContain(FUERA)
      })

      it('lo dijo la lectura de a quién se paga y empieza otro turno: se ve cómo pagar en cuanto se sabe', async () => {
        red.responde[DETALLE] = sinRed
        red.responde['/prepay-info'] = cobro('validando')
        const p = await abrir()
        retirado(p)
        red.responde['/prepay-info'] = cobro('awaiting_payment')
        pedido = { ...rechazada(AJENA), awaitingPaymentAt: hace(0) }
        await p.volver()
        expect(p.texto()).toContain(NUMERO)
      })

      it('una lectura que falla no lo dice: se sigue pudiendo pagar', async () => {
        const p = await abrir()
        for (const falla of [
          sinRed,
          () => problema(500, 'internal'),
          () => problema(404, 'not_found'),
        ]) {
          red.responde[DETALLE] = falla
          await avanza(p, 8_000)
          sePuedePagar(p)
        }
      })

      it('rechazan la captura que mandó otro aparato: con el turno nuevo se vuelve a pagar', async () => {
        const p = await abrir()
        const alDia = red.responde[DETALLE]
        red.responde[DETALLE] = () =>
          contesta({ ...detalle(), status: 'validando', proofAttempt: 1 })
        await avanza(p, 8_000)
        retirado(p)
        if (alDia) red.responde[DETALLE] = alDia
        pedido = { ...rechazada(AJENA), awaitingPaymentAt: hace(0) }
        await avanza(p, 8_000)
        sePuedePagar(p)
      })

      it('con una captura elegida o en duda ya no se ofrece enviarla', async () => {
        red.responde[CONFIRMAR] = sinRed
        const p = await abrir()
        await enviar(p)
        expect(p.boton('Volver a enviar la captura')).toBeDefined()
        red.responde[DETALLE] = () => contesta({ ...detalle(), status: 'cancelled' })
        await avanza(p, 8_000)
        retirado(p)
        expect(p.boton('Volver a enviar la captura')).toBeUndefined()
      })
    })

    it('si después falla la lectura, sigue contando con la última', async () => {
      const p = await abrir()
      red.responde[DETALLE] = sinRed
      await avanza(p, 50_000)
      sePuedePagar(p)
      await avanza(p, 10_000)
      vencido(p)
    })

    it.each([
      ['se canceló', { status: 'cancelled' }],
      ['otro aparato mandó la captura', { status: 'validando', proofAttempt: 1 }],
      ['el servidor no pudo leer los plazos', {}],
    ])('vencido, y %s entre una lectura y otra: no vuelve a mandar pagar', async (_n, cambio) => {
      const p = await abrir()
      await avanza(p, 60_000)
      vencido(p)
      // El detalle ya lo sabe; el seguimiento va atrás.
      const bien = red.responde[DETALLE]
      red.responde[DETALLE] = () => contesta({ ...detalle(), ...cambio, currentWait: null })
      await p.volver()
      vencido(p)
      await avanza(p, 24_000)
      vencido(p)
      // Un plazo nuevo sí lo levanta.
      if (bien) red.responde[DETALLE] = bien
      pedido = { ...pedido, awaitingPaymentAt: hace(0) }
      await avanza(p, 8_000)
      sePuedePagar(p)
    })

    it.each([
      ['otro intento', () => rechazada(AJENA)],
      ['otro plazo', () => pedido],
    ])('vencido, y empieza %s del que no se sabe el plazo: se enseña cómo pagar', async (_n, otro) => {
      const p = await abrir()
      await avanza(p, 60_000)
      vencido(p)
      pedido = { ...otro(), awaitingPaymentAt: hace(0) }
      red.responde[DETALLE] = () => contesta({ ...detalle(), currentWait: null })
      await p.volver()
      comoSiempre(p)
    })

    it('si deja de dar el plazo antes de que venza, no se esconde cómo pagar', async () => {
      const p = await abrir()
      await avanza(p, 30_000)
      red.responde[DETALLE] = () => contesta({ ...detalle(), currentWait: null })
      await avanza(p, 40_000)
      comoSiempre(p)
    })

    describe('al abrir, con la hora del celular pasada del plazo', () => {
      /** Mientras no contesta: ni a quién pagar, ni la subida, ni que venció. */
      function sinDecidir(p: Pestana) {
        expect(p.texto()).not.toContain(NUMERO)
        expect(p.texto()).not.toMatch(/paga ahora|te toca pagar|realiza tu pago|procesando/i)
        expect(p.texto()).not.toMatch(/subir|se acabó el tiempo|no pudimos|si ya pagaste/i)
        expect(cuantas(p, 'Escríbenos')).toBe(1)
      }
      const colgar = () => {
        const { espera: colgada, soltar } = pausa<Response>()
        red.responde[DETALLE] = () => colgada
        return soltar
      }

      it.each<[string, number, () => Response, (p: Pestana) => void]>([
        ['queda tiempo', 5, () => contesta(detalle()), sePuedePagar],
        ['venció', 15, () => contesta(detalle()), vencido],
        ['no se pudo leer', 5, () => problema(500, 'internal'), comoSiempre],
      ])('espera la primera respuesta: %s', async (_n, minutos, respuesta, queda) => {
        adelanto = 20
        pedido = { ...espera(), awaitingPaymentAt: hace(minutos) }
        const soltar = colgar()
        const p = await abrir()
        sinDecidir(p)
        soltar(respuesta())
        await p.descansa()
        queda(p)
      })

      it('no espera más de tres segundos, y si después dice que venció, se esconde', async () => {
        pedido = { ...espera(), awaitingPaymentAt: hace(16) }
        const soltar = colgar()
        const p = await abrir()
        sinDecidir(p)
        await p.descansa(3_050)
        comoSiempre(p)
        soltar(contesta(detalle()))
        await p.descansa()
        vencido(p)
      })

      it('vencido de verdad: el número no se pinta ni un instante', async () => {
        pedido = { ...espera(), awaitingPaymentAt: hace(16) }
        const pintado: string[] = []
        const mira = new MutationObserver((cambios) => {
          for (const { addedNodes, target } of cambios) {
            for (const n of addedNodes) pintado.push(n.textContent ?? '')
            pintado.push(target.nodeType === Node.TEXT_NODE ? (target.textContent ?? '') : '')
          }
        })
        mira.observe(document.body, { childList: true, subtree: true, characterData: true })
        const soltar = colgar()
        const p = await abrir()
        soltar(contesta(detalle()))
        await p.descansa()
        vencido(p)
        mira.disconnect()
        expect(pintado.join()).toContain('Se acabó el tiempo')
        expect(pintado.join()).not.toMatch(new RegExp(`${NUMERO}|Paga ahora`))
      })

      it('con la hora sin pasar del plazo no espera a nadie', async () => {
        colgar()
        sePuedePagar(await abrir())
      })
    })

    it('entró otra cuenta en el navegador: no se pide con su sesión', async () => {
      const p = await abrir()
      entra('cliente-b')
      await avanza(p, 24_000)
      expect(red.llegaron.filter((l) => l.startsWith('cliente-b') && l.endsWith(DETALLE))).toEqual(
        [],
      )
      sePuedePagar(p)
    })

    it.each([
      ['vencida', 'con tiempo', 0, 600, sePuedePagar],
      ['con tiempo', 'vencida', 600, 0, vencido],
    ])('una respuesta %s que llega tarde no pisa a la nueva, %s', async (_v, _n, vieja, nueva, queda) => {
      const con = (remainingSeconds: number) =>
        contesta({
          ...detalle(),
          currentWait: { kind: 'payment', totalMinutes: 15, remainingSeconds },
        })
      const { espera: colgada, soltar } = pausa<Response>()
      red.responde[DETALLE] = () => colgada
      const p = await abrir()
      red.responde[DETALLE] = () => con(nueva)
      await p.volver()
      queda(p)
      soltar(con(vieja))
      await p.descansa()
      queda(p)
    })

    it('lo que se tarda en contestar también se descuenta', async () => {
      const { espera: colgada, soltar } = pausa<Response>()
      const respuesta = contesta(detalle())
      red.responde[DETALLE] = () => colgada
      const p = await abrir()
      red.responde[DETALLE] = sinRed
      await avanza(p, 40_000)
      soltar(respuesta)
      await p.descansa()
      expect(p.texto()).toContain('Tiempo para pagar0:20')
      await avanza(p, 20_000)
      vencido(p)
    })

    it('segundo intento: lo vencido del primero no cuenta, tampoco si llega tarde', async () => {
      adelanto = 20
      pedido = { ...pedido, awaitingPaymentAt: hace(14) }
      const p = await abrir()
      await avanza(p, 60_000)
      vencido(p)
      const delPrimero = contesta(detalle())
      const { espera: colgada, soltar } = pausa<Response>()
      red.responde[DETALLE] = () => colgada
      await avanza(p, 8_000)
      // El negocio rechazó la captura: el servidor empieza otro plazo.
      red.responde[DETALLE] = sinRed
      pedido = { ...rechazada(AJENA), awaitingPaymentAt: hace(0) }
      await p.volver()
      comoSiempre(p)
      red.responde[DETALLE] = () => contesta(detalle())
      await p.volver()
      expect(p.texto()).toContain('Tiempo para pagar15:00')
      soltar(delPrimero)
      await p.descansa()
      expect(p.texto()).toContain('Tiempo para pagar15:00')
      await avanza(p, 14 * 60_000)
      sePuedePagar(p)
      await avanza(p, 60_000)
      vencido(p)
    })

    it('el celular durmió y su reloj se paró: al volver a la pestaña se sabe que venció', async () => {
      const p = await abrir()
      sePuedePagar(p)
      // Pasan dos minutos para el servidor y ninguno para la página.
      adelanto = -2
      await p.volver()
      vencido(p)
    })

    it('en cero no parpadea si la siguiente lectura redondea un segundo de más', async () => {
      const p = await abrir()
      await avanza(p, 60_000)
      vencido(p)
      red.responde[DETALLE] = () =>
        contesta({
          ...detalle(),
          currentWait: { kind: 'payment', totalMinutes: 15, remainingSeconds: 1 },
        })
      await p.volver()
      vencido(p)
    })

    it('se lee solo mientras espera el pago y con la pestaña a la vista', async () => {
      const p = await abrir()
      expect(lecturas()).toBe(1)
      await avanza(p, 8_000)
      expect(lecturas()).toBe(2)
      const oculta = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      await avanza(p, 24_000)
      expect(lecturas()).toBe(2)
      oculta.mockRestore()
      pedido = { ...pedido, status: 'validando', proofUrl: AJENA, validatingAt: hace(0) }
      await avanza(p, 8_000)
      const hasta = lecturas()
      await avanza(p, 24_000)
      expect(lecturas()).toBe(hasta)
    })

    it('el pedido de otra persona, por el enlace compartido: ni se pide', async () => {
      red.responde['/rest/v1/orders'] = () => Response.json([])
      await abrir()
      expect(lecturas()).toBe(0)
    })
  })

  it.each([
    ['sin captura', null, true],
    ['con captura', AJENA, false],
  ])('cancelado, %s', async (_n, proofUrl, ofrece) => {
    pedido = { ...espera(), status: 'cancelled', cancelReason: 'prepay_timeout', proofUrl } as never
    const p = await abrir()
    expect(p.texto()).toMatch(/escríbenos/i)
    expect(enlace() !== undefined).toBe(ofrece)
  })
})

describe('no se pudo leer a quién pagar', () => {
  const FALLO = 'No pudimos cargar los datos para pagar.'
  const DATOS = '/prepay-info'
  let bien: typeof red.responde
  beforeEach(() => {
    bien = { ...red.responde }
  })
  afterEach(() => vi.useRealTimers())

  /** Todo lo que ordena pagar, menos el riel y el reloj, que solo dicen en qué va. */
  function noOrdenaPagar(p: Pestana) {
    for (const orden of ['Paga ahora', 'te toca pagar', 'Realiza tu pago', 'Ya puedes pagar']) {
      expect(p.texto()).not.toContain(orden)
    }
  }

  it.each([
    ['sin red', sinRed, FALLO],
    ['un 500', () => problema(500, 'internal'), FALLO],
    [
      'contesta sin cuenta',
      () =>
        Response.json({
          data: { businessName: 'La Florencia', yapeNumber: null, paymentQr: null, total: 53 },
        }),
      'Todavía no vemos a qué número pagar. Vuelve a abrir tu pedido en un momento.',
    ],
  ])('%s: se le dice, no se le manda pagar, y al volver los datos aparecen', async (_n, falla, aviso) => {
    red.responde = { ...bien, [DATOS]: falla }
    const p = await abrir()
    expect(p.texto()).toContain(aviso)
    noOrdenaPagar(p)
    // Quien ya pagó la puede subir igual, y pedir ayuda.
    expect(p.boton('Ya pagué · Subir captura')).toBeDefined()
    expect(p.texto()).toContain('Escríbenos')

    red.responde = bien
    await p.volver()
    expect(p.texto()).toContain(NUMERO)
    expect(p.texto()).toContain('Paga ahora')
    expect(p.texto()).not.toContain(aviso)
  })

  it('se reintenta solo con el sondeo, y para al tenerlos', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    red.responde = { ...bien, [DATOS]: sinRed }
    const p = await abrir()
    const pasan = async (ms: number) => {
      vi.advanceTimersByTime(ms)
      await p.descansa()
    }
    const lecturas = () => red.llegaron.filter((l) => l.includes(DATOS)).length
    await pasan(8_000)
    expect(p.texto()).toContain(FALLO)
    expect(lecturas()).toBe(2)
    red.responde = bien
    await pasan(8_000)
    expect(p.texto()).toContain(NUMERO)
    await pasan(24_000)
    expect(lecturas()).toBe(3)
  })

  it('«Reintentar» no espera al sondeo', async () => {
    red.responde = { ...bien, [DATOS]: sinRed }
    const p = await abrir()
    red.responde = bien
    await p.tocar('Reintentar')
    expect(p.texto()).toContain(NUMERO)
  })

  it('mientras se leen tampoco se manda pagar, ni se dice que falló', async () => {
    const lectura = pausa<Response>()
    red.responde = { ...bien, [DATOS]: () => lectura.espera }
    const p = await abrir()
    noOrdenaPagar(p)
    expect(p.texto()).not.toContain(FALLO)
  })
})
