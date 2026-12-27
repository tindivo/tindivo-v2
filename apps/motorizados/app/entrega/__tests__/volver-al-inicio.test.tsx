// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** La ficha de Entregas que no pudo cargar: «Volver al inicio» tampoco acaba en la página de error (M-1). */

const router = { push: vi.fn(), replace: vi.fn(), back: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('@/lib/api', () => ({
  api: { get: () => Promise.reject(new TypeError('Failed to fetch')), post: vi.fn() },
}))
let web = false
vi.stubGlobal('fetch', async () => {
  if (!web) throw new TypeError('Failed to fetch')
  return new Response(null, { status: 200 })
})

const { rememberOpened, resetGoHomeForTests } = await import('@/lib/go-home')
const { OfflineBanner } = await import('@/components/offline-banner')
const { default: EntregaPage } = await import('../[id]/page')

const PARAMS = Promise.resolve({ id: 'c1' })
const espera = () => act(() => new Promise((r) => setTimeout(r, 30)))
async function abre() {
  await act(async () => {
    render(
      <>
        <OfflineBanner />
        <Suspense>
          <EntregaPage params={PARAMS} />
        </Suspense>
      </>,
    )
  })
  return screen.findByText('Volver al inicio')
}

beforeEach(() => {
  web = false
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  resetGoHomeForTests()
})

it('sin señal no sigue el enlace, y lo dice; al volver la señal, va', async () => {
  const volver = await abre()
  expect(fireEvent.click(volver)).toBe(false)
  await espera()
  expect(router.replace).not.toHaveBeenCalled()
  expect(screen.getByText(/Sin conexión. Reintentando…/)).toBeTruthy()

  web = true
  fireEvent.click(volver)
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'))
})

it('abierta desde su tarjeta vuelve al tablero sin red', async () => {
  rememberOpened('c1')
  fireEvent.click(await abre())
  await espera()
  expect(router.back).toHaveBeenCalledTimes(1)
})
