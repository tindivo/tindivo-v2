import { DomainError, PaymentBlockedError } from '@tindivo/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleError, problem } from './problem'

describe('handleError', () => {
  afterEach(() => vi.restoreAllMocks())

  it('responde un 500 genérico y no deja el message ni el stack del error en el log', async () => {
    const written: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    const err = new Error('falló +51 987 654 321 juana@example.pe sk_live_abc123', {
      cause: new Error('causa +51 987 654 321'),
    })
    err.name = 'PostgrestError'
    err.stack = `PostgrestError: ${err.message}\n    at insertar (/app/repo.ts:10:5)`
    const res = handleError(err, 'req-1')
    expect(res.status).toBe(500)
    const body = await res.text()
    const log = written.join('')
    for (const text of [body, log]) {
      expect(text).not.toContain('987 654 321')
      expect(text).not.toContain('juana@example.pe')
      expect(text).not.toContain('sk_live_abc123')
    }
    expect(log).toContain('unhandled_error')
    expect(log).toContain('PostgrestError')
    expect(log).toContain('repo.ts:10:5')
  })

  it('con un objeto plano o una cadena lanzados tampoco deja su contenido', async () => {
    const written: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    for (const thrown of [
      { message: 'juana@example.pe sk_live_abc123', details: '+51 987 654 321', code: '23505' },
      'falló +51 987 654 321 juana@example.pe sk_live_abc123',
    ]) {
      const res = handleError(thrown, 'req-2')
      expect(res.status).toBe(500)
      const body = await res.text()
      for (const text of [body, written.join('')]) {
        expect(text).not.toContain('987 654 321')
        expect(text).not.toContain('juana@example.pe')
        expect(text).not.toContain('sk_live_abc123')
      }
    }
    expect(written.join('')).toContain('"code":"23505"')
  })

  it('un cuerpo que no es JSON es un 422 validation_error, no un 500', async () => {
    const res = await new Request('http://x/', { method: 'POST', body: '{"a":' })
      .json()
      .catch((e: unknown) => handleError(e, 'req-3'))
    expect((res as Response).status).toBe(422)
    const body = (await (res as Response).json()) as { code: string }
    expect(body.code).toBe('validation_error')
  })

  it('un id que no es UUID (22P02 de la base) es un 404 not_found, no un 500', async () => {
    const res = handleError(new Error('invalid input syntax for type uuid: "abc"'), 'req-4')
    expect(res.status).toBe(404)
    expect(((await res.json()) as { code: string }).code).toBe('not_found')
    const plano = handleError({ message: 'invalid input syntax for type uuid: "x"', code: '22P02' })
    expect(plano.status).toBe(404)
  })

  it('otro error de sintaxis de la base sigue siendo un 500', () => {
    expect(handleError(new Error('invalid input syntax for type numeric: "x"')).status).toBe(500)
  })

  it('el 422 por JSON roto y el 404 por uuid dejan un warn con el requestId y sin el mensaje', () => {
    const written: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    handleError(new SyntaxError('Unexpected token juana@example.pe'), 'req-j')
    handleError(new Error('invalid input syntax for type uuid: "juana@example.pe"'), 'req-u')
    const log = written.join('')
    expect(log).toContain('invalid_json_body')
    expect(log).toContain('invalid_uuid_param')
    expect(log).toContain('req-j')
    expect(log).toContain('req-u')
    expect(log).not.toContain('juana@example.pe')
    expect(log).not.toContain('unhandled_error')
  })
})

describe('reason', () => {
  it('es un miembro de extensión: no cambia code ni HTTP, y sin reason no aparece', async () => {
    const con = problem('forbidden', { reason: 'prepay_required', detail: 'x' })
    expect(con.status).toBe(403)
    expect(await con.json()).toMatchObject({
      code: 'forbidden',
      status: 403,
      reason: 'prepay_required',
    })
    const sin = (await problem('forbidden', { detail: 'x' }).json()) as Record<string, unknown>
    expect('reason' in sin).toBe(false)
  })

  it('un DomainError con reason la lleva al cuerpo', async () => {
    const res = handleError(new DomainError('plato', 'validation_error', 'item_unavailable'))
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'validation_error', reason: 'item_unavailable' })
  })
})

describe('PB-1 · pedido bloqueado por un pago rechazado sin resolver', () => {
  it('es 409 conflict con reason payment_blocked y el short_id del pedido que bloquea', async () => {
    const res = handleError(new PaymentBlockedError('AB2CD3EF'))
    expect(res.status).toBe(409)
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      code: 'conflict',
      status: 409,
      reason: 'payment_blocked',
      blockingShortId: 'AB2CD3EF',
    })
    expect(body.detail).toContain('#AB2CD3EF')
  })

  it('con el UUID del pedido, va en blockingOrderId; sin él, el campo no aparece', async () => {
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
    const con = await handleError(new PaymentBlockedError('AB2CD3EF', id)).json()
    expect(con).toMatchObject({ blockingShortId: 'AB2CD3EF', blockingOrderId: id })
    const sin = (await handleError(new PaymentBlockedError('AB2CD3EF')).json()) as object
    expect('blockingOrderId' in sin).toBe(false)
  })

  it('sin bloqueo, blockingShortId no aparece', async () => {
    const body = (await handleError(new DomainError('x', 'conflict')).json()) as Record<
      string,
      unknown
    >
    expect('blockingShortId' in body).toBe(false)
    expect('previousShortId' in body).toBe(false)
  })
})
