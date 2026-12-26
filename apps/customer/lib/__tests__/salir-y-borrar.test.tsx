// @vitest-environment jsdom
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cambios,
  entra,
  guardada,
  montarNavegador,
  pausa,
  red,
  reposar,
  sinSesion,
} from './navegador'

/** Borrar la cuenta y cerrar sesión, con las pantallas de verdad: qué se envía, qué queda y qué ve la persona. */

/** `@supabase/ssr` guarda un cliente por página: sin esto, todas las pestañas usarían el de la primera. */
vi.mock('@supabase/ssr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@supabase/ssr')>()
  const build = real.createBrowserClient as (url: string, key: string, options: object) => unknown
  return {
    ...real,
    createBrowserClient: (url: string, key: string, options: object) =>
      build(url, key, { ...options, isSingleton: false }),
  }
})
const ir = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ir, usePathname: () => '/cuenta' }))
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as string}</a>
  ),
}))
vi.mock('@/components/address-sheet', () => ({ AddressSheet: () => null }))
vi.mock('@/components/gates/phone-gate-modal', () => ({ PhoneGateModal: () => null }))

let cerrar: Array<() => void> = []
/** Otra pestaña: módulos y React nuevos. `pantalla` se importa dentro para que sea de esa copia. */
async function abrir(pantalla: () => Promise<ReactElement>) {
  vi.resetModules()
  const elemento = await pantalla()
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const caja = document.createElement('div')
  document.body.append(caja)
  const raiz = createRoot(caja)
  await act(async () => {
    raiz.render(elemento)
    await reposar()
  })
  cerrar.push(() => {
    act(() => raiz.unmount())
    caja.remove()
  })
  const boton = (texto: string) => {
    const b = [...caja.querySelectorAll('button')].find((x) => x.textContent?.includes(texto))
    if (!b) throw new Error(`no hay botón «${texto}»: ${caja.textContent}`)
    return b
  }
  return {
    caja,
    boton,
    alerta: () => caja.querySelector('[role=alert]')?.textContent ?? null,
    espera: (ms?: number) => act(async () => void (await reposar(ms))),
    tocar: (texto: string) =>
      act(async () => {
        boton(texto).click()
        await reposar()
      }),
    escribir: (texto: string) =>
      act(async () => {
        const campo = caja.querySelector('input') as HTMLInputElement
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          campo,
          texto,
        )
        campo.dispatchEvent(new Event('input', { bubbles: true }))
      }),
  }
}

beforeEach(() => {
  montarNavegador()
  ir.replace.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  for (const c of cerrar) c()
  cerrar = []
  await reposar()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('borrar la cuenta', () => {
  const BORRAR = 'Borrar mi cuenta definitivamente'
  const borrado = () => cambios().filter((l) => l.includes('/customer/account'))
  const abrirPanel = () =>
    abrir(async () => {
      const { DeleteAccountPanel } = await import(
        '@/features/account/components/delete-account-panel'
      )
      return <DeleteAccountPanel />
    })

  it('B entra en otra pestaña antes de confirmar: no se envía nada, B sigue dentro y se dice que no se borró', async () => {
    entra('cliente-a')
    const p = await abrirPanel()
    await p.escribir('BORRAR')
    entra('cliente-b')
    await p.tocar(BORRAR)
    expect(cambios()).toEqual([])
    expect(guardada()).toBe('cliente-b')
    expect(p.alerta()).toBe('No pudimos borrar tu cuenta. Revisa tu conexión e inténtalo de nuevo.')
    // Insistir tampoco: el panel es de quien lo abrió.
    await p.tocar(BORRAR)
    expect(cambios()).toEqual([])
  })

  it('B entra mientras el servidor borra la de A: se borra la de A y B conserva su sesión', async () => {
    entra('cliente-a')
    const servidor = pausa<Response>()
    red.responde = { '/customer/account': () => servidor.espera }
    const p = await abrirPanel()
    await p.escribir('BORRAR')
    await p.tocar(BORRAR)
    entra('cliente-b')
    servidor.soltar(new Response(null, { status: 204 }))
    await p.espera()
    expect(borrado()).toEqual(['cliente-a DELETE /customer/account'])
    expect(cambios().filter((l) => l.startsWith('cliente-b'))).toEqual([])
    expect(guardada()).toBe('cliente-b')
    expect(p.caja.textContent).toContain('Listo: tu cuenta se borró')
  })

  it('sin nadie más: se borra la suya, sale y se dice (control)', async () => {
    entra('cliente-a')
    const p = await abrirPanel()
    await p.escribir('BORRAR')
    await p.tocar(BORRAR)
    expect(borrado()).toEqual(['cliente-a DELETE /customer/account'])
    expect(guardada()).toBeNull()
    expect(p.caja.textContent).toContain('Listo: tu cuenta se borró')
  })

  it('sin sesión al abrir: pide iniciarla (control)', async () => {
    sinSesion()
    const p = await abrirPanel()
    expect(p.caja.textContent).toContain('primero tienes que iniciar sesión')
  })
})
