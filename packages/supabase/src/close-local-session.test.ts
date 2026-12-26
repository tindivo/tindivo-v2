import { AuthApiError, AuthRetryableFetchError } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { closeLocalSession } from './sign-out-local'

/** Quién sigue dentro después de un `signOut` que devolvió error: a veces nadie (W-1 de la revisión de 73a23349). */

const sinRed = new AuthRetryableFetchError('Failed to fetch', 0)
const refreshInvalido = new AuthApiError('Invalid Refresh Token', 400, 'refresh_token_not_found')

function cliente(opts: { signOut: () => Promise<unknown>; session?: unknown; lectura?: Error }) {
  const getSession = vi.fn(async () => ({
    data: { session: opts.session ?? null },
    error: opts.lectura ?? null,
  }))
  return { client: { auth: { signOut: opts.signOut, getSession } } as never, getSession }
}

describe('closeLocalSession', () => {
  it('sin error, la sesión quedó cerrada', async () => {
    const { client } = cliente({ signOut: async () => ({ error: null }) })
    expect(await closeLocalSession(client, null)).toBe('ok')
  })

  it('con un refresh inválido auth-js borra la sesión: quedó cerrada', async () => {
    const { client } = cliente({ signOut: async () => ({ error: refreshInvalido }) })
    expect(await closeLocalSession(client, null)).toBe('ok')
  })

  it('con otro error y la sesión todavía ahí, no se cerró', async () => {
    const { client } = cliente({ signOut: async () => ({ error: refreshInvalido }), session: {} })
    expect(await closeLocalSession(client, null)).toBe('error')
  })

  it('si no se puede leer la sesión, no se da por cerrada', async () => {
    const { client } = cliente({
      signOut: async () => ({ error: refreshInvalido }),
      lectura: new Error('storage'),
    })
    expect(await closeLocalSession(client, null)).toBe('error')
  })

  it('sin red no se relee la sesión: serían otros 25 s de espera', async () => {
    const { client, getSession } = cliente({ signOut: async () => ({ error: sinRed }) })
    expect(await closeLocalSession(client, null)).toBe('error')
    expect(getSession).not.toHaveBeenCalled()
  })

  it('si signOut lanza y la sesión sigue ahí, no se cerró', async () => {
    const { client } = cliente({
      signOut: async () => {
        throw new Error('lock stolen')
      },
      session: {},
    })
    expect(await closeLocalSession(client, null)).toBe('error')
  })
})
