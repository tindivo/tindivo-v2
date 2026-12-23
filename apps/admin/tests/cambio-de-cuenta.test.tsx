// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * CAX-D-007: con A mirando el panel entra B sin pasar por el login (otra pestaña). La puerta solo sabía «hay sesión»,
 * así que la pantalla de A seguía montada, con los nombres, teléfonos e importes que A leyó, y publicaba sus lecturas
 * pendientes. La puerta está por encima de TODAS las pantallas: se prueba con apelaciones y con una cualquiera.
 */

type Sesion = { user: { id: string }; access_token: string } | null
let sesion: Sesion = null
let avisar: (evento: string, s: Sesion) => void = () => {}
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: {
      getSession: async () => ({ data: { session: sesion } }),
      onAuthStateChange: (cb: typeof avisar) => {
        avisar = cb
        return { data: { subscription: { unsubscribe: () => {} } } }
      },
    },
  }),
}))
vi.mock('next/link', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}))

type Peticion = { path: string; auth: string | null; responder: (r: Response) => void }
let peticiones: Peticion[] = []

const { AuthGate } = await import('@/components/auth-gate')
const { default: ApelacionesPage } = await import('@/app/apelaciones/page')

const cuenta = (id: string) => ({ user: { id }, access_token: `tok-${id}` })
async function entra(id: string | null, evento = 'SIGNED_IN') {
  sesion = id ? cuenta(id) : null
  await act(async () => avisar(evento, sesion))
}
const lista = (customerName?: string) => {
  const items = customerName
    ? [
        {
          id: 'ap-1',
          customerName,
          customerPhone: '987654321',
          refundAmount: 42,
          orderShortId: 'ABCD2345',
          appealStatus: 'pending',
          createdAt: '2026-12-22T20:00:00Z',
        },
      ]
    : []
  return new Response(JSON.stringify({ data: { items, total: items.length } }), { status: 200 })
}
async function responder(de: string, r: () => Response) {
  const suyas = peticiones.filter((p) => p.auth === `Bearer tok-${de}`)
  peticiones = peticiones.filter((p) => p.auth !== `Bearer tok-${de}`)
  await act(async () => {
    for (const p of suyas) p.responder(r())
  })
}

beforeEach(async () => {
  peticiones = []
  vi.stubGlobal(
    'fetch',
    (url: string, init: RequestInit) =>
      new Promise<Response>((r) => {
        const auth = new Headers(init.headers).get('authorization')
        peticiones.push({ path: new URL(url).pathname, auth, responder: r })
      }),
  )
  sesion = cuenta('admin-a')
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('apelaciones: entra B con los datos de A en pantalla y no los ve', async () => {
  await act(async () => {
    render(
      <AuthGate>
        <ApelacionesPage />
      </AuthGate>,
    )
  })
  await responder('admin-a', () => lista('Cliente de A'))
  expect(screen.getAllByText('Cliente de A').length).toBeGreaterThan(0)

  await entra('admin-b')
  expect(screen.queryAllByText('Cliente de A')).toHaveLength(0)
  expect(screen.queryAllByText(/987654321/)).toHaveLength(0)
  await responder('admin-b', () => lista('Cliente de B'))
  expect(screen.getAllByText('Cliente de B').length).toBeGreaterThan(0)
})

it('apelaciones: la lectura de A que responde con B dentro no se publica', async () => {
  await act(async () => {
    render(
      <AuthGate>
        <ApelacionesPage />
      </AuthGate>,
    )
  })
  await entra('admin-b')
  await responder('admin-b', () => lista())
  await responder('admin-a', () => lista('Cliente de A'))
  expect(screen.queryAllByText('Cliente de A')).toHaveLength(0)
})

/** Cualquier pantalla: guarda lo que leyó y no sabe nada de cuentas. */
function Pantalla({ montajes }: { montajes: string[] }) {
  const [dato] = useState(() => `leído por ${sesion?.user.id}`)
  useEffect(() => {
    montajes.push(dato)
  }, [dato, montajes])
  return <p>{dato}</p>
}

it('cualquier pantalla se monta de nuevo con otra cuenta, y NO con un refresco de token de la misma', async () => {
  const montajes: string[] = []
  await act(async () => {
    render(
      <AuthGate>
        <Pantalla montajes={montajes} />
      </AuthGate>,
    )
  })
  await entra('admin-a', 'TOKEN_REFRESHED')
  expect(montajes).toEqual(['leído por admin-a'])
  await entra('admin-b')
  expect(screen.getByText('leído por admin-b')).toBeTruthy()
  expect(montajes).toEqual(['leído por admin-a', 'leído por admin-b'])
  await entra(null, 'SIGNED_OUT')
  expect(screen.getByRole('button', { name: 'Entrar' })).toBeTruthy()
})
