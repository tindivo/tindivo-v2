// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

/** Que auth-js devuelva ese error con una pestaña congelada lo prueba `pestana-congelada.test.ts`. */
const { signInWithPassword } = vi.hoisted(() => ({ signInWithPassword: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      signInWithPassword,
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  }),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ replace: () => {}, push: () => {} }),
}))

const { DashboardChrome } = await import('../chrome')

afterEach(cleanup)

it.each([
  [
    'otra pestaña está atascada',
    { message: 'Otra sesión entró en este navegador', status: 503, code: 'session_write_stuck' },
    'Cierra las otras pestañas de Tindivo e intenta de nuevo.',
  ],
  [
    'de verdad entró otra sesión',
    { message: 'Otra sesión entró en este navegador', status: 409 },
    'Otra sesión entró en este navegador',
  ],
  [
    'el servidor no responde',
    { message: 'Service Unavailable', status: 503 },
    'Service Unavailable',
  ],
  [
    'otro error',
    { message: 'Invalid login credentials', status: 400 },
    'Invalid login credentials',
  ],
])('al entrar, si %s, dice lo suyo', async (_c, error, texto) => {
  signInWithPassword.mockResolvedValue({ data: { user: null, session: null }, error })
  render(<DashboardChrome>{null}</DashboardChrome>)
  fireEvent.change(await screen.findByLabelText('Correo'), { target: { value: 'a@b.pe' } })
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: /entrar/i }))
  expect(await screen.findByText(texto)).toBeTruthy()
  expect(screen.getByRole('button', { name: /entrar/i }).hasAttribute('disabled')).toBe(false)
})
