// Qué se guarda y qué se imprime de un fallo, sin imports de Deno para poder probarlo desde vitest
// (apps/api/lib/__tests__/send-push-redaction.test.ts).
//
// NUNCA el texto de un error ni el cuerpo de una respuesta: ahí viajan teléfonos, tokens, endpoints (que son una
// credencial) y URL firmadas, y `push_delivery_log` y los registros de la función los guardarían meses (CAX-BS-002). Todo
// lo que devuelven estas funciones sale de listas cerradas o es un número con tope. Lo que no está en una lista se dice
// que no se reconoció; no se copia.
import { DbReadError } from './db-result.ts'
import { APNS_REASONS, FCM_CODES, safeCode } from './native.ts'

const ERROR_NAMES: ReadonlySet<string> = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'AggregateError',
  'AbortError',
  'TimeoutError',
  'InvalidCharacterError',
  'DataError',
  'OperationError',
  'WebPushError',
  // Los de Deno.
  'ConnectionRefused',
  'ConnectionReset',
  'ConnectionAborted',
  'NotConnected',
  'TimedOut',
  'InvalidData',
  'UnexpectedEof',
  'NotFound',
  'PermissionDenied',
  'Http',
])

const NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
  'EPROTO',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_INVALID_URL',
])

/** Razones de Web Push que no están entre las de las apps nativas (Apple las manda en `reason`). */
const WEB_REASONS: ReadonlySet<string> = new Set([
  ...APNS_REASONS,
  'BadAuthorizationHeader',
  'BadJwtToken',
  'ExpiredJwtToken',
  'BadWebPushTopic',
  'BadUrgency',
  'BadTtl',
  'VapidPkHashMismatch',
])

/** FCM contesta a Web Push con una frase: de ella solo sale la etiqueta. */
const PHRASES: readonly [RegExp, string][] = [
  [/unsubscribed or expired/i, 'unsubscribed'],
  [/not correspond to the sender ID/i, 'vapid_mismatch'],
  [/invalid jwt/i, 'invalid_jwt'],
]

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined
}

/** El tipo del error y, si lo trae, el código de red. Un nombre o un código fuera de la lista no se copia. */
function kindOf(e: unknown): string {
  for (const code of [field(e, 'code'), field(field(e, 'cause'), 'code')]) {
    if (typeof code === 'string' && NETWORK_CODES.has(code)) return code
  }
  const name = field(e, 'name')
  return typeof name === 'string' && ERROR_NAMES.has(name) ? name : 'Error'
}

/** `index.ts:925`: el primer punto de esta función en la traza. Se quita antes el mensaje, que va dentro de ella. */
function whereOf(e: unknown): string {
  const stack = field(e, 'stack')
  if (typeof stack !== 'string') return ''
  const message = String(field(e, 'message') ?? '')
  const start = message ? stack.lastIndexOf(message) : -1
  const frames = start < 0 ? stack : stack.slice(start + message.length)
  // La carpeta cambia entre local y Supabase; una dirección web es de una dependencia, no nuestra.
  for (const line of frames.split('\n')) {
    const at = /[\\/](index|native|customer-text|expired-text|ops-alert|request-kind|task-group)\.ts:(\d{1,5}):\d{1,5}\)?$/.exec(line)
    if (at && !/https?:/.test(line)) return ` en ${at[1]}.ts:${at[2]}`
  }
  return ''
}

/** Para la línea de «fallo interno»: qué lectura falló y con qué código, o el tipo del error y dónde. */
export function describeFailure(e: unknown): string {
  return e instanceof DbReadError ? e.message : `${kindOf(e)}${whereOf(e)}`
}

function providerOf(endpoint: string): string {
  let host = ''
  try {
    host = new URL(endpoint).hostname
  } catch {
    return 'otro'
  }
  if (host.endsWith('.push.apple.com')) return 'apple'
  if (host.endsWith('.googleapis.com')) return 'fcm'
  if (host.endsWith('.push.services.mozilla.com')) return 'mozilla'
  if (host.endsWith('.notify.windows.com')) return 'windows'
  return 'otro'
}

function reasonOf(body: unknown): string | null {
  if (typeof body !== 'string' || body.trim() === '') return null
  let json: unknown = null
  try {
    json = JSON.parse(body)
  } catch {
    // No es JSON: puede ser una frase conocida.
  }
  const reason = safeCode(field(json, 'reason'), WEB_REASONS)
  if (reason) return reason
  // Mozilla: un número de tres cifras.
  const errno = field(json, 'errno')
  if (typeof errno === 'number' && Number.isInteger(errno) && errno >= 100 && errno <= 999) return `errno_${errno}`
  const status = safeCode(field(field(json, 'error'), 'status'), FCM_CODES)
  if (status) return status
  return PHRASES.find(([phrase]) => phrase.test(body))?.[1] ?? 'unknown_reason'
}

/**
 * Un envío de Web Push que falló: el estado HTTP (`null` si no hubo respuesta) y el texto para `error_message`:
 * proveedor, estado y razón, p. ej. `fcm http_410 unsubscribed` o `apple sin_respuesta ECONNRESET`.
 */
export function describeWebPushFailure(e: unknown, endpoint: string): { status: number | null; text: string } {
  const provider = providerOf(endpoint)
  const code = field(e, 'statusCode')
  if (typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599) {
    const reason = reasonOf(field(e, 'body'))
    return { status: code, text: `${provider} http_${code}${reason ? ` ${reason}` : ''}` }
  }
  const message = String(field(e, 'message') ?? '')
  // web-push rechaza la suscripción antes de llamar a nadie, o corta la espera.
  const kind = /^The subscription |^No user (public key|auth) /.test(message)
    ? 'invalid_subscription'
    : message === 'Socket timeout'
      ? 'timeout'
      : kindOf(e)
  return { status: null, text: `${provider} sin_respuesta ${kind}` }
}
