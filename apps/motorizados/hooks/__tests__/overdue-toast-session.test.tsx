// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * D-005, causa raíz: el resto del estado de módulo ligado a la cuenta.
 *
 * - La alarma de «pedido en rojo» recuerda qué vencidos ya avisó. Es de quien estaba mirando: con otra cuenta, lo
 *   que ya estaba en rojo al entrar no es novedad, y no debe sonar por lo que vio la anterior.
 * - El aviso de éxito pendiente de una navegación («entregado · Cobraste S/ …») espera en `sessionStorage` a que se
 *   monte la shell. Con otra cuenta en medio, no se le enseña a la nueva.
 */

let available: { id: string }[] = []
vi.mock('../use-driver-orders', () => ({
  useDriverOrders: () => ({ available }),
}))
vi.mock('../use-now', () => ({ useNow: () => Date.parse('2026-12-20T00:20:00Z') }))
vi.mock('@/lib/urgency', () => ({ orderUrgency: () => 'overdue' }))

const { bindSessionOwner, resetSessionScopeForTests } = await import('@/lib/session-scope')
const { useOverdueFeedback } = await import('../use-overdue-feedback')
const { DriverToastHost, notifyDriverSuccess } = await import('@/components/driver-toast')

const vibrate = vi.fn()

beforeEach(() => {
  resetSessionScopeForTests()
  sessionStorage.clear()
  vibrate.mockClear()
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true })
})
afterEach(() => {
  cleanup()
  resetSessionScopeForTests()
})

describe('la alarma de vencidos es de la cuenta', () => {
  it('B entra con un vencido que A no había visto: no suena por lo que vio A', () => {
    bindSessionOwner('a')
    available = [{ id: 'o1' }]
    const h = renderHook(() => useOverdueFeedback())

    act(() => bindSessionOwner('b'))
    available = [{ id: 'o1' }, { id: 'o2' }]
    h.rerender()

    expect(vibrate).not.toHaveBeenCalled()
  })

  it('con la misma cuenta, un vencido nuevo sí suena (control)', () => {
    bindSessionOwner('a')
    available = [{ id: 'o1' }]
    const h = renderHook(() => useOverdueFeedback())
    available = [{ id: 'o1' }, { id: 'o2' }]
    h.rerender()
    expect(vibrate).toHaveBeenCalledTimes(1)
  })
})

describe('el aviso de éxito pendiente es de la cuenta', () => {
  it('A deja un aviso pendiente, entra B y se monta la shell: B no lo ve', () => {
    bindSessionOwner('a')
    notifyDriverSuccess('Pedido entregado · Cobraste S/ 25.00')
    act(() => bindSessionOwner('b'))

    render(<DriverToastHost />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('sin cambio de cuenta, el aviso pendiente se ve al montar (control)', () => {
    bindSessionOwner('a')
    notifyDriverSuccess('Pedido entregado · Cobraste S/ 25.00')
    render(<DriverToastHost />)
    expect(screen.getByRole('status').textContent).toContain('Cobraste S/ 25.00')
  })
})
