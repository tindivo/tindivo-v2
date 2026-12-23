import { afterEach, describe, expect, it } from 'vitest'
import { ApiError, ApiHttpError, createApiClient } from '../index'

/**
 * CAX-D-011: un 502 con la página HTML de un intermediario salía como `SyntaxError`, y quien llamaba no podía
 * distinguirlo de no tener red. El estado HTTP se conserva en `ApiHttpError`, que no es un `ApiError`: no lo dijo la
 * API, así que no es un veredicto y nadie puede regenerar una clave de idempotencia por él.
 */

const originalFetch = globalThis.fetch
const responde = (body: string | null, status: number) => {
  globalThis.fetch = (async () => new Response(body, { status })) as typeof fetch
}
const api = createApiClient({ baseUrl: 'https://x/api/v1' })
const fallo = (p: Promise<unknown>) => p.catch((e: unknown) => e)

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('error HTTP que no trae un Problem Details', () => {
  it.each([
    ['HTML de un intermediario', '<html>Bad gateway</html>', 502],
    ['cuerpo vacío', null, 503],
    ['texto plano del enrutador mientras se despliega', '404 page not found', 404],
    ['JSON ajeno, sin `code`', '{"message":"Bad gateway"}', 502],
    ['JSON que no es un objeto', 'null', 500],
  ])('%s: conserva el estado y no se hace pasar por un veredicto de la API', async (_caso, body, status) => {
    responde(body, status)
    const err = await fallo(api.get('/driver/orders/1'))
    expect(err).toBeInstanceOf(ApiHttpError)
    expect(err).not.toBeInstanceOf(ApiError)
    expect((err as ApiHttpError).status).toBe(status)
    expect((err as ApiHttpError).path).toBe('/driver/orders/1')
  })

  it('en una descarga binaria, igual', async () => {
    responde('<html>Bad gateway</html>', 502)
    expect(await fallo(api.getBlob('/reporte.pdf'))).toMatchObject({
      name: 'ApiHttpError',
      status: 502,
    })
  })

  it('un Problem Details sigue siendo un ApiError (control)', async () => {
    responde('{"type":"about:blank","title":"conflict","status":409,"code":"conflict"}', 409)
    expect(await fallo(api.get('/x'))).toBeInstanceOf(ApiError)
  })

  it('un 200 que no es JSON (portal cautivo de un wifi) no es un error del servidor (control)', async () => {
    responde('<html>Inicia sesión en el wifi</html>', 200)
    expect(await fallo(api.get('/x'))).toBeInstanceOf(SyntaxError)
  })
})
