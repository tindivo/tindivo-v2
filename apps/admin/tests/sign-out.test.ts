import { expect, it, vi } from 'vitest'

/** `signOut` devuelve el error en vez de lanzarlo y conserva la sesión: el panel tiene que decirlo (R-5). */

let error: { message: string } | null = null
vi.mock('@tindivo/supabase', () => ({ signOutLocal: async () => ({ error }) }))
vi.mock('@tindivo/ui', () => ({ unsubscribeFromPush: async () => 'unsubscribed' }))
vi.mock('../lib/api', () => ({ api: { request: vi.fn() } }))
vi.mock('../lib/supabase/client', () => ({ getSupabaseBrowser: () => ({}) }))

const { signOutDevice } = await import('../lib/sign-out')

it('devuelve ok si el servidor confirma el cierre', async () => {
  error = null
  expect(await signOutDevice()).toBe('ok')
})

it('devuelve error si no lo confirma', async () => {
  error = { message: 'Failed to fetch' }
  expect(await signOutDevice()).toBe('error')
})
