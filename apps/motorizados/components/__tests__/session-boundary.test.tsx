// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * `SessionBoundary` remonta su subárbol cuando la cuenta que había deja de estar, y solo entonces (D-005, causa raíz).
 * Lo de A —estado de React, efectos, suscripciones— no pasa a B; y el arranque (`null`→A) no paga un remontaje.
 */

const { bindSessionOwner, resetSessionScopeForTests, sessionAccount, subscribeAccountChange } =
  await import('@/lib/session-scope')
const { SessionBoundary } = await import('../session-boundary')

let montajes = 0
function Hijo() {
  const [nota, setNota] = useState('')
  useEffect(() => {
    montajes++
  }, [])
  return (
    <button type="button" onClick={() => setNota('de A')}>
      nota:{nota}
    </button>
  )
}

beforeEach(() => {
  resetSessionScopeForTests()
  montajes = 0
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('SessionBoundary · una cuenta, un montaje', () => {
  it('el arranque (sin dueño → A) no remonta; A → B directamente sí, y el estado de A se va', () => {
    render(
      <SessionBoundary>
        <Hijo />
      </SessionBoundary>,
    )
    act(() => bindSessionOwner('a'))
    expect(montajes).toBe(1)

    act(() => screen.getByRole('button').click())
    expect(screen.getByRole('button').textContent).toBe('nota:de A')

    act(() => bindSessionOwner('b'))
    expect(montajes).toBe(2)
    expect(screen.getByRole('button').textContent).toBe('nota:')
  })

  it('A → sin sesión remonta; sin sesión → B ya no vuelve a remontar', () => {
    act(() => bindSessionOwner('a'))
    render(
      <SessionBoundary>
        <Hijo />
      </SessionBoundary>,
    )
    act(() => bindSessionOwner(null))
    expect(montajes).toBe(2)
    act(() => bindSessionOwner('b'))
    expect(montajes).toBe(2)
  })
})

describe('subscribeAccountChange · el aviso de «otra cuenta» a los stores', () => {
  it('avisa en A → B y en A → sin sesión; no en el arranque ni al entrar tras salir', () => {
    let avisos = 0
    const off = subscribeAccountChange(() => avisos++)
    const antes = sessionAccount()

    bindSessionOwner('a')
    expect(avisos).toBe(0)
    bindSessionOwner('b')
    expect(avisos).toBe(1)
    bindSessionOwner(null)
    expect(avisos).toBe(2)
    bindSessionOwner('a')
    expect(avisos).toBe(2)
    expect(sessionAccount()).toBe(antes + 2)
    off()
  })
})
