import { UUID_RE } from './uuid'

/**
 * Lee o genera el X-Request-Id para correlación de logs.
 *
 * Lo manda el cliente y va a los logs y al cuerpo de los errores: solo se acepta
 * si es un UUID. Cualquier otro valor (un teléfono, un código, un token) se
 * descarta y se genera uno, para que no llegue a ningún registro.
 */
export function getRequestId(req: Request): string {
  const incoming = req.headers.get('x-request-id')
  return incoming !== null && UUID_RE.test(incoming) ? incoming : crypto.randomUUID()
}
