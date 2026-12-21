// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetSessionScopeForTests, sessionEpoch, sessionOwner } from '@/lib/session-scope'

type Listener = (event: string, session: { user: { id: string } } | null) => void
let listener: Listener | null = null
let initial: Promise<{ data: { session: { user: { id: string } } | null } }> = Promise.resolve({
  data: { session: null },
})

vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: () => initial,
      onAuthStateChange: (cb: Listener) => {
        listener = cb
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
    },
  }),
}))

const { SessionScopeBinder } = await import('../session-scope-binder')

afterEach(() => {
  cleanup()
  listener = null
  resetSessionScopeForTests()
})

describe('SessionScopeBinder', () => {
  it('liga el dueño a la sesión de Supabase y sube el epoch en A → sin sesión → B y en A → A', async () => {
    initial = Promise.resolve({ data: { session: { user: { id: 'a' } } } })
    render(<SessionScopeBinder />)
    await act(async () => {})
    expect(sessionOwner()).toBe('a')
    const e1 = sessionEpoch()

    act(() => listener?.('TOKEN_REFRESHED', { user: { id: 'a' } }))
    expect(sessionEpoch()).toBe(e1)

    act(() => listener?.('SIGNED_OUT', null))
    expect(sessionOwner()).toBeNull()
    act(() => listener?.('SIGNED_IN', { user: { id: 'b' } }))
    expect(sessionOwner()).toBe('b')
    const e2 = sessionEpoch()
    expect(e2).toBeGreaterThan(e1)

    act(() => listener?.('SIGNED_OUT', null))
    act(() => listener?.('SIGNED_IN', { user: { id: 'b' } }))
    expect(sessionOwner()).toBe('b')
    expect(sessionEpoch()).toBeGreaterThan(e2)
  })

  it('si recuperar la sesión revienta, no hay dueño', async () => {
    initial = Promise.reject(new Error('Invalid Refresh Token'))
    render(<SessionScopeBinder />)
    await act(async () => {})
    expect(sessionOwner()).toBeNull()
  })
})
