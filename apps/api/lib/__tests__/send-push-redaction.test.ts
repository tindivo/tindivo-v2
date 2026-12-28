/**
 * CAX-BS-002 (Codex, versión final): `send-push` no guarda, imprime ni responde texto libre de un proveedor o de un error.
 *
 * Corre el `index.ts` REAL con web-push y el cliente de la base cambiados por dobles: los dobles devuelven errores con
 * datos sintéticos por todas partes y se mira todo lo que sale: consola, respuesta y `push_delivery_log`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const SECRETOS = {
  telefono: '+51987654321',
  celular: '987654321',
  codigo: '481516',
  token: 'dGVzdC10b2tlbi1zaW50ZXRpY28tMTIzNDU2Nzg5MA',
  jwt: 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJzaW50ZXRpY28ifQ.c2luLWZpcm1h',
  firmada: 'https://ejemplo.invalid/storage/v1/object/sign/receipts/x.png?token=firma-sintetica',
}
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/endpoint-sintetico-abcdef'
const TEXTO = `fallo para ${SECRETOS.telefono} (${SECRETOS.celular}) codigo ${SECRETOS.codigo} token ${SECRETOS.token} ${SECRETOS.jwt} en ${ENDPOINT} con ${SECRETOS.firmada}`

const estado = vi.hoisted(() => ({
  /** `setVapidDetails`: lanza si la configuración está mal. */
  configurar: () => {},
  enviar: (async () => ({})) as (sub: { endpoint: string }) => Promise<unknown>,
  /** Lo que devuelve cada tabla o RPC; una función que lanza simula que ni siquiera hubo respuesta. */
  respuestas: {} as Record<string, () => { data: unknown; error: unknown }>,
  insertados: [] as Record<string, unknown>[],
  borrados: [] as string[],
}))

vi.mock('jsr:@supabase/functions-js/edge-runtime.d.ts', () => ({}))
vi.mock('npm:web-push@3.6.7', () => ({
  default: {
    setVapidDetails: () => estado.configurar(),
    sendNotification: (sub: { endpoint: string }) => estado.enviar(sub),
  },
}))
vi.mock('jsr:@supabase/supabase-js@2', () => {
  const responder = (nombre: string) =>
    (estado.respuestas[nombre] ?? (() => ({ data: null, error: null })))()
  const consulta = (tabla: string) => {
    const q: Record<string, unknown> = {
      insert: (fila: Record<string, unknown>) => {
        if (tabla === 'push_delivery_log') estado.insertados.push(fila)
        return Promise.resolve({ error: null })
      },
      update: () => q,
      delete: () => {
        estado.borrados.push(tabla)
        return q
      },
      // biome-ignore lint/suspicious/noThenProperty: la consulta de supabase-js es «thenable» y aquí se imita.
      then: (ok: (r: unknown) => unknown, mal: (e: unknown) => unknown) =>
        new Promise((resolve) => resolve(responder(tabla))).then(ok, mal),
    }
    for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'maybeSingle', 'single'])
      q[m] = () => q
    return q
  }
  return {
    createClient: () => ({
      from: consulta,
      rpc: async (nombre: string) => responder(nombre),
    }),
  }
})

let handler: (req: Request) => Promise<Response>
let salida: string[] = []

beforeAll(async () => {
  vi.stubGlobal('Deno', {
    env: { get: (k: string) => (k.startsWith('VAPID_') ? 'x' : undefined) },
    serve: (h: typeof handler) => {
      handler = h
    },
  })
  await import('../../../../supabase/functions/send-push/index.ts')
})

beforeEach(() => {
  salida = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      // Como lo imprimiría la consola: un Error sale con su mensaje, su traza y sus campos.
      salida.push(
        a
          .map((x) => (x instanceof Error ? `${x.stack} ${JSON.stringify(x)}` : String(x)))
          .join(' '),
      )
    })
  }
  estado.insertados = []
  estado.borrados = []
  estado.enviar = async () => ({})
  const evento = { event_type: 'CashDelivered', aggregate_id: 'a', payload: {} }
  estado.respuestas = {
    claim_push_event: () => ({ data: [evento], error: null }),
    cash_settlements: () => ({
      data: Object.assign([], {
        businesses: { user_id: 'u' },
        driver_id: 'd',
        business_id: 'b',
        delivered_amount: 10,
      }),
      error: null,
    }),
    push_subscriptions: () => ({
      data: [{ id: 's1', endpoint: ENDPOINT, p256dh: 'p', auth: 'a', failure_count: 0 }],
      error: null,
    }),
  }
})
afterEach(() => vi.restoreAllMocks())

async function correr() {
  const res = await handler(
    new Request('http://localhost/send-push', {
      method: 'POST',
      body: JSON.stringify({ event_id: '11111111-1111-4111-8111-111111111111' }),
    }),
  )
  return { status: res.status, texto: await res.text() }
}

/** Ni un dato sintético en nada de lo que sale, tampoco a trozos del tope de 500 caracteres. */
function sinSecretos(texto: string) {
  const todo = [texto, ...salida, JSON.stringify(estado.insertados)].join('\n')
  for (const [nombre, valor] of Object.entries({ ...SECRETOS, endpoint: ENDPOINT })) {
    expect(todo, nombre).not.toContain(valor)
  }
  expect(todo).not.toMatch(/sintetic|ejemplo\.invalid|fallo para/)
}

/** El error de web-push: `statusCode`, `headers`, `body` y `endpoint`, como en su `web-push-error.js`. */
const delProveedor = (statusCode: unknown, body: string) =>
  Object.assign(new Error('Received unexpected response code'), {
    name: 'WebPushError',
    statusCode,
    headers: { location: SECRETOS.firmada },
    body,
    endpoint: ENDPOINT,
  })

describe('Web Push: del fallo queda una descripción cerrada', () => {
  it.each([
    ['texto libre del proveedor', delProveedor(403, TEXTO), 403, 'fcm http_403 unknown_reason'],
    [
      'un JSON con texto libre',
      delProveedor(400, JSON.stringify({ reason: TEXTO, message: TEXTO })),
      400,
      'fcm http_400 unknown_reason',
    ],
    ['un cuerpo vacío', delProveedor(500, ''), 500, 'fcm http_500'],
    ['la suscripción ya no existe', delProveedor(404, TEXTO), 404, 'fcm http_404 unknown_reason'],
    [
      'la suscripción caducó',
      delProveedor(410, `push subscription has unsubscribed or expired. ${TEXTO}`),
      410,
      'fcm http_410 unsubscribed',
    ],
    [
      'llave VAPID de otro',
      delProveedor(
        403,
        `the key in the authorization header does not correspond to the sender ID used to subscribe this user. ${TEXTO}`,
      ),
      403,
      'fcm http_403 vapid_mismatch',
    ],
    [
      'un estado que no es un número',
      delProveedor(SECRETOS.celular, TEXTO),
      null,
      'fcm sin_respuesta WebPushError',
    ],
    [
      'un fallo de red con el endpoint en el mensaje',
      Object.assign(new TypeError(TEXTO), { code: 'ECONNRESET' }),
      null,
      'fcm sin_respuesta ECONNRESET',
    ],
    [
      'un fallo de red sin código conocido',
      Object.assign(new TypeError(TEXTO), { code: SECRETOS.token }),
      null,
      'fcm sin_respuesta TypeError',
    ],
    [
      'un error con el nombre cambiado',
      Object.assign(new Error(TEXTO), { name: SECRETOS.token }),
      null,
      'fcm sin_respuesta Error',
    ],
    ['el tiempo agotado', new Error('Socket timeout'), null, 'fcm sin_respuesta timeout'],
    [
      'llaves de la suscripción dañadas',
      new Error('The subscription p256dh value should be 65 bytes long.'),
      null,
      'fcm sin_respuesta invalid_subscription',
    ],
    ['algo que no es un Error', TEXTO, null, 'fcm sin_respuesta Error'],
  ])('%s', async (_, error, codigo, mensaje) => {
    estado.enviar = async () => {
      throw error
    }
    const r = await correr()
    expect(r.status).toBe(200)
    expect(JSON.parse(r.texto)).toEqual({ ok: true, recipients: 1, sent: 0, failed: 1 })
    expect(estado.insertados).toEqual([
      {
        subscription_id: 's1',
        event_type: 'CashDelivered',
        status: 'error',
        error_code: codigo,
        error_message: mensaje,
      },
    ])
    // Solo un 404 o un 410 borran la suscripción, como antes.
    expect(estado.borrados).toEqual(codigo === 404 || codigo === 410 ? ['push_subscriptions'] : [])
    sinSecretos(r.texto)
  })

  it.each([
    ['https://web.push.apple.com/x', 403, '{"reason":"BadJwtToken"}', 'apple http_403 BadJwtToken'],
    [
      'https://updates.push.services.mozilla.com/x',
      410,
      `{"code":410,"errno":106,"message":"${SECRETOS.token}"}`,
      'mozilla http_410 errno_106',
    ],
    ['https://x.notify.windows.com/x', 406, '', 'windows http_406'],
    [
      `https://${SECRETOS.token}.invalid/x`,
      500,
      '{"errno":987654321}',
      'otro http_500 unknown_reason',
    ],
    [SECRETOS.token, 500, '', 'otro http_500'],
  ])('dice de qué proveedor es y su código: %s', async (endpoint, codigo, cuerpo, mensaje) => {
    estado.respuestas.push_subscriptions = () => ({
      data: [{ id: 's1', endpoint, p256dh: 'p', auth: 'a', failure_count: 0 }],
      error: null,
    })
    estado.enviar = async () => {
      throw delProveedor(codigo, cuerpo)
    }
    const r = await correr()
    expect(estado.insertados).toMatchObject([{ error_code: codigo, error_message: mensaje }])
    sinSecretos(r.texto)
  })
})

describe('el fallo interno: 500 y una línea que dice qué falló y dónde, sin su texto', () => {
  const linea = () => salida.filter((l) => l.includes('fallo interno'))

  it('un error cualquiera: su tipo y la línea del código', async () => {
    estado.respuestas.cash_settlements = () => {
      // La segunda línea del mensaje imita un punto de la traza: de ahí tampoco se saca nada.
      throw new TypeError(`${TEXTO}\n    at x (file:///send-push/index.ts:48151:6)`)
    }
    const r = await correr()
    expect(r).toEqual({ status: 500, texto: '{"ok":false,"error":"internal"}' })
    expect(linea()).toHaveLength(1)
    expect(linea()[0]).toMatch(/^\[send-push\] fallo interno: TypeError( en [a-z-]+\.ts:\d{1,5})?$/)
    expect(linea()[0]).not.toContain('48151')
    sinSecretos(r.texto)
  })

  it('un defecto nuestro: dice la línea de `index.ts`', async () => {
    // La segunda lectura espera una lista: esto la rompe dentro de la función.
    estado.respuestas.cash_settlements = () => ({
      data: { businesses: { user_id: 'u' }, driver_id: 'd', business_id: 'b' },
      error: null,
    })
    expect((await correr()).status).toBe(500)
    expect(linea()[0]).toMatch(/^\[send-push\] fallo interno: TypeError en index\.ts:\d{3,4}$/)
  })

  it('una lectura fallida: qué tabla y su código, también al buscar motorizados', async () => {
    estado.respuestas.cash_settlements = () => ({
      data: null,
      error: { code: '57014', message: TEXTO },
    })
    const caja = await correr()
    expect(caja.status).toBe(500)
    expect(linea()).toEqual(['[send-push] fallo interno: [send-push] cash_settlements: 57014'])
    sinSecretos(caja.texto)

    salida = []
    estado.respuestas.claim_push_event = () => ({
      data: [{ event_type: 'CourierStepped', aggregate_id: 'a', payload: { action: 'requested' } }],
      error: null,
    })
    estado.respuestas.courier_orders = () => ({
      data: { id: 'a', short_id: 'S1', status: 'requested', driver_id: null },
      error: null,
    })
    estado.respuestas.drivers = () => ({ data: null, error: { code: TEXTO, message: TEXTO } })
    const moto = await correr()
    expect(moto.status).toBe(500)
    expect(linea()).toEqual(['[send-push] fallo interno: [send-push] drivers: sin_codigo'])
    sinSecretos(moto.texto)
  })

  it('el reclamo del evento falla: 503 y solo el código', async () => {
    estado.respuestas.claim_push_event = () => ({
      data: null,
      error: { code: '42501', message: TEXTO },
    })
    const r = await correr()
    expect(r.status).toBe(503)
    expect(salida).toEqual(['[send-push] claim_push_event falló: 42501'])
    sinSecretos(r.texto)
  })
})

/** Los mensajes son los de web-push 3.6.7; con la librería real, `send-push-config-http.integration.test.ts`. */
describe('configuración rota: 500 que dice qué variable está mal, sin su valor', () => {
  it.each([
    [`Vapid subject is not a valid URL. ${TEXTO}`, 'VAPID_SUBJECT no es una URL'],
    [
      `Vapid subject is not an https: or mailto: URL. ${TEXTO}`,
      'VAPID_SUBJECT no empieza por https: ni mailto:',
    ],
    ['Vapid public key should be 65 bytes long when decoded.', 'VAPID_PUBLIC_KEY no mide 65 bytes'],
    [
      'Vapid private key must be a URL safe Base 64 (without "=")',
      'VAPID_PRIVATE_KEY no es base64url sin «=»',
    ],
    [TEXTO, 'Error'],
  ])('caso %#', async (mensaje, detalle) => {
    const sano = handler
    estado.configurar = () => {
      throw new Error(mensaje)
    }
    vi.resetModules()
    try {
      await import('../../../../supabase/functions/send-push/index.ts')
      const r = await correr()
      expect(r.status).toBe(500)
      expect(JSON.parse(r.texto)).toEqual({
        ok: false,
        error: 'config',
        detail: `setVapidDetails: ${detalle}`,
      })
      expect(salida).toContain(`[send-push] config invalida: setVapidDetails: ${detalle}`)
      sinSecretos(r.texto)
    } finally {
      estado.configurar = () => {}
      handler = sano
    }
  })
})
