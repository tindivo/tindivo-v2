// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProfileImageUploader } from '@/features/configuracion/components/profile-image-uploader'
import { type CreateOrderPayload, useCreateOrder } from '@/features/nuevo/hooks/use-create-order'
import { useOrderActions } from '@/features/pedidos/hooks/use-order-actions'
import type { OrderVM } from '@/lib/orders/view-model'
import { bindSessionOwner } from '@/lib/session-scope'

/**
 * CAX-D-002, efectos posteriores: entre un paso y el siguiente de una acción de A puede entrar B. El segundo paso no
 * sale a nombre de B, y lo que A dejó en vuelo no le suena ni le mueve la pantalla.
 */

type Sesion = { user: { id: string }; access_token: string }
let sesion: Sesion
let alSubir: () => void = () => {}
vi.mock('@/lib/supabase/client', () => ({
  getSupabaseBrowser: () => ({
    auth: { getSession: async () => ({ data: { session: sesion } }) },
    storage: {
      from: () => ({
        upload: async () => {
          alSubir()
          return { error: null }
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn/${path}` } }),
      }),
    },
  }),
}))
vi.mock('@tindivo/images', () => ({
  UPLOAD_CACHE_CONTROL: '1',
  validateImageInput: () => null,
  compressImage: async (f: File) => f,
}))
const { sonar, refetchOrders, replace } = vi.hoisted(() => ({
  sonar: vi.fn(),
  refetchOrders: vi.fn(async () => {}),
  replace: vi.fn(),
}))
vi.mock('@/lib/sound', () => ({ createKitchenSoundTrigger: () => sonar }))
vi.mock('@/components/dashboard/chrome', () => ({ useDashboard: () => ({ refetchOrders }) }))
vi.mock('@/components/dashboard/shell', () => ({ useDashboard: () => ({ bizId: 'negocio-a' }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))

const red = vi.fn<typeof fetch>()
const enviadas = () =>
  red.mock.calls.map(([url, init]) => [
    `${init?.method} ${new URL(String(url)).pathname.replace('/api/v1', '')}`,
    new Headers(init?.headers).get('authorization'),
  ])
function entra(id: string) {
  sesion = { user: { id }, access_token: `tok-${id}` }
  bindSessionOwner(id)
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  alSubir = () => {}
  red.mockReset()
  red.mockImplementation(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', red)
  for (const f of [sonar, refetchOrders, replace]) f.mockClear()
  entra('a')
})
afterEach(() => {
  cleanup()
  bindSessionOwner(null)
  vi.unstubAllGlobals()
})

async function subirLogo() {
  const { container } = render(
    <ProfileImageUploader
      currentUrl={null}
      onUploaded={() => {}}
      bucket="logos"
      pathSuffix="logo"
      field="logoUrl"
      width={10}
      height={10}
      placeholderLabel="Logo"
    />,
  )
  const entrada = container.querySelector('input[type=file]') as HTMLInputElement
  await act(async () => {
    fireEvent.change(entrada, { target: { files: [new File(['x'], 'logo.png')] } })
  })
}

it('logo: si B entra mientras A lo sube, B no se queda con el logo de A', async () => {
  alSubir = () => entra('b')
  await subirLogo()
  expect(enviadas()).toEqual([])
})

it('logo con la misma cuenta: se guarda (control)', async () => {
  await subirLogo()
  expect(enviadas()).toEqual([['PATCH /business/profile', 'Bearer tok-a']])
})

it('aceptar en dos pasos: si B entra tras el primero, el segundo no sale', async () => {
  red.mockImplementation(async () => {
    entra('b')
    return new Response(JSON.stringify({ data: { status: 'pending_acceptance' } }), { status: 200 })
  })
  const selected = { rowId: 'row-a', id: 'AAAAAAAA', status: 'validando' } as unknown as OrderVM
  const { result } = renderHook(() =>
    useOrderActions({ selected, supportWhatsapp: null, bizName: 'Pollería', refetchOrders }),
  )
  await act(async () => {
    await result.current.actions.onAccept(20)
  })
  expect(enviadas()).toEqual([['POST /business/orders/row-a/validate', 'Bearer tok-a']])
  expect(sonar).not.toHaveBeenCalled()
})

it('pedido manual de A que responde con B dentro: ni suena, ni refresca, ni mueve la pantalla de B', async () => {
  let responder: () => void = () => {}
  red.mockImplementation(
    () =>
      new Promise((r) => {
        responder = () => r(new Response('{}', { status: 201 }))
      }),
  )
  const pedido: CreateOrderPayload = {
    prep: 20,
    name: 'Vecina',
    phone: '987654001',
    reference: 'Portón verde',
    payment: 'pending_cash',
    amount: '30',
    paysWith: '',
    walletPart: '',
    cashPart: '',
    band: 'near',
    addressDirectoryId: null,
  }
  const { result } = renderHook(() => useCreateOrder())
  await act(async () => {
    const envio = result.current.submit(pedido, true)
    await vi.waitFor(() => expect(enviadas()).toEqual([['POST /business/orders', 'Bearer tok-a']]))
    entra('b')
    responder()
    await envio
  })
  expect(sonar).not.toHaveBeenCalled()
  expect(refetchOrders).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
})
