// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/**
 * CAX-D-002, efectos posteriores: hay acciones que esperan entre un paso y el siguiente (subir la captura y DESPUÉS
 * registrar la devolución). Si durante la espera entra B, el segundo paso empezaba ya con B dentro y salía a su nombre.
 */

type Sesion = { user: { id: string }; access_token: string }
let sesion: Sesion
let alSubir: () => void = () => {}
const subidas: string[] = []

const apelacion = {
  id: 'ap-1',
  type: 'rejected_proof_disputed',
  status: 'open',
  order_id: 'o-1',
  business_id: 'n-1',
  customer_user_id: 'c-1',
  customer_phone: '987654321',
  appeal_status: 'approved',
  refund_status: 'pending',
  refund_amount: 42,
  created_at: '2026-12-22T20:00:00Z',
  updated_at: '2026-12-22T20:00:00Z',
}

/** Consulta encadenable: `reports` devuelve la apelación; el resto, una fila con su usuario. */
function consulta(tabla: string) {
  const fila = tabla === 'reports' ? apelacion : { user_id: 'u-1' }
  const cadena: Record<string, unknown> = {
    maybeSingle: async () => ({ data: fila, error: null }),
    // biome-ignore lint/suspicious/noThenProperty: así son las consultas de supabase-js
    then: (r: (v: unknown) => void) => r({ data: [], error: null }),
  }
  const proxy: unknown = new Proxy(cadena, { get: (t, k) => t[k as string] ?? (() => proxy) })
  return proxy
}
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesion } }) },
    from: consulta,
    storage: {
      from: () => ({
        upload: async (path: string) => {
          subidas.push(path)
          alSubir()
          return { error: null }
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn/${path}` } }),
        createSignedUrl: async () => ({ data: null }),
      }),
    },
  }),
}))
vi.mock('@tindivo/images', () => ({
  UPLOAD_CACHE_CONTROL: '1',
  validateImageInput: () => null,
  compressImage: async (f: File) => f,
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock('next/link', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}))

const { bindSessionOwner, StaleSessionError } = await import('@/lib/session-scope')
const { uploadStorePhoto } = await import('@/components/store/store-api')
const { ProductForm } = await import('@/components/store/product-form')
const { openImpersonation } = await import('@/lib/impersonate')
const { default: ApelacionDetallePage } = await import('@/app/apelaciones/[id]/page')

const red = vi.fn<typeof fetch>()
const escrituras = () =>
  red.mock.calls
    .filter(([, init]) => init?.method !== 'GET')
    .map(([url, init]) => [
      `${init?.method} ${new URL(String(url)).pathname.replace('/api/v1', '')}`,
      new Headers(init?.headers).get('authorization'),
    ])
const foto = new File(['x'], 'foto.png', { type: 'image/png' })
function entra(id: string) {
  sesion = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

beforeEach(() => {
  subidas.length = 0
  alSubir = () => {}
  red.mockReset()
  red.mockImplementation(async (url) => {
    const articulo = { id: 'art-1', status: 'draft', title: 'Casaca', images: [] }
    const data = String(url).endsWith('/categories') ? [] : articulo
    return new Response(JSON.stringify({ data }), { status: 200 })
  })
  vi.stubGlobal('fetch', red)
  vi.stubGlobal('open', vi.fn())
  URL.createObjectURL = () => 'blob:x'
  URL.revokeObjectURL = () => {}
  entra('a')
})
afterEach(() => {
  cleanup()
  bindSessionOwner(null)
  vi.unstubAllGlobals()
})

async function registrarDevolucion() {
  await act(async () => {
    render(
      <Suspense>
        <ApelacionDetallePage params={Promise.resolve({ id: 'ap-1' })} />
      </Suspense>,
    )
  })
  fireEvent.click(screen.getByRole('button', { name: 'Registrar devolución' }))
  const entrada = document.querySelector('input[type=file]') as HTMLInputElement
  fireEvent.change(entrada, { target: { files: [foto] } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar devolución' }))
  })
}

it('devolución: B entra mientras A sube la captura, y no queda registrada a nombre de B', async () => {
  alSubir = () => entra('b')
  await registrarDevolucion()
  expect(subidas).toHaveLength(1)
  expect(escrituras()).toEqual([])
})

it('devolución con la misma cuenta: se registra con su token (control)', async () => {
  await registrarDevolucion()
  expect(escrituras()).toEqual([['POST /admin/appeals/ap-1/refund', 'Bearer tok-a']])
})

it('foto de la tienda: B entra entre las dos subidas; ni segunda subida ni registro', async () => {
  alSubir = () => entra('b')
  await expect(uploadStorePhoto('art-1', foto)).rejects.toBeInstanceOf(StaleSessionError)
  expect(subidas).toHaveLength(1)
  expect(escrituras()).toEqual([])
})

it('artículo: lo que A dejó sin guardar no se guarda como B al desmontarse su pantalla', async () => {
  const montado = render(<ProductForm initialId="art-1" />)
  const titulo = await screen.findByPlaceholderText('Ej.: Casaca jean talla M')
  fireEvent.change(titulo, { target: { value: 'Casaca de A' } })
  // Es el orden de `AuthGate`: primero se sabe que entró B y después se desmonta la pantalla de A.
  entra('b')
  montado.unmount()
  await act(async () => {})
  expect(escrituras()).toEqual([])
})

it('artículo: al salir de la pantalla con la misma cuenta sí se guarda (control)', async () => {
  const montado = render(<ProductForm initialId="art-1" />)
  const titulo = await screen.findByPlaceholderText('Ej.: Casaca jean talla M')
  fireEvent.change(titulo, { target: { value: 'Casaca de A' } })
  montado.unmount()
  await vi.waitFor(() =>
    expect(escrituras()).toEqual([['PATCH /admin/store/art-1', 'Bearer tok-a']]),
  )
})

it('entrar como un negocio: si B entra mientras se busca, no se pide el enlace a su nombre', async () => {
  const buscar = openImpersonation('businesses', 'n-1')()
  entra('b')
  await buscar
  expect(escrituras()).toEqual([])
})
