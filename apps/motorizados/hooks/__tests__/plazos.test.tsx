// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

/**
 * CAX-DE-005: el plazo del «no apareció» sale de `app_settings.timers`. Si la lectura falla se usa el de fábrica, pero no
 * para toda la sesión: la siguiente pantalla vuelve a pedirlo.
 */

const leer = vi.fn()
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: leer }) }) }),
  }),
}))
const { useDriverTimers } = await import('../use-queue-lead')

function Plazo() {
  return <p>{useDriverTimers().noShowWaitMinutes} min</p>
}

afterEach(cleanup)

it('si falla la lectura, la siguiente pantalla la repite; con el valor, no se pide más', async () => {
  leer.mockResolvedValueOnce({ data: null, error: { message: 'Failed to fetch' } })
  await act(async () => void render(<Plazo />))
  expect(screen.getByText('5 min')).toBeTruthy()
  cleanup()

  leer.mockResolvedValue({ data: { value: { noShowWaitMinutes: 10 } }, error: null })
  await act(async () => void render(<Plazo />))
  expect(screen.getByText('10 min')).toBeTruthy()
  cleanup()

  await act(async () => void render(<Plazo />))
  expect(screen.getByText('10 min')).toBeTruthy()
  expect(leer).toHaveBeenCalledTimes(2)
})
