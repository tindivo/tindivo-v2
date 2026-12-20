import { describe, expect, it } from 'vitest'
import { getRequestId } from '../request-id'

const UUID = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b'
const req = (id?: string) =>
  new Request('http://localhost/x', { headers: id === undefined ? {} : { 'x-request-id': id } })

describe('getRequestId', () => {
  it('conserva un UUID válido', () => {
    expect(getRequestId(req(UUID))).toBe(UUID)
    expect(getRequestId(req(UUID.toUpperCase()))).toBe(UUID.toUpperCase())
  })

  it('genera un UUID si no llega el encabezado', () => {
    expect(getRequestId(req())).toMatch(/^[0-9a-f-]{36}$/)
  })

  it.each([
    ['teléfono', '+51987654321'],
    ['código de 6 dígitos', '123456'],
    ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.firma-secreta'],
    ['SID completo de Twilio', 'VAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
    ['UUID con basura', `${UUID} 987654321`],
  ])('reemplaza %s por un UUID generado', (_nombre, valor) => {
    const id = getRequestId(req(valor))
    expect(id).not.toBe(valor)
    expect(id).not.toContain(valor)
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  })
})
