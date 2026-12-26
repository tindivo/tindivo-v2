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
  vi.useRealTimers()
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

describe.each([
  ['Cerrar sesión', 'local'],
  ['Perdí mi teléfono', 'global'],
])('«%s» en Mi cuenta', (boton, scope) => {
  const FALLO = 'No pudimos cerrar tu sesión. Revisa tu internet e inténtalo de nuevo.'
  const sinRed = () => Promise.reject(new TypeError('Failed to fetch'))
  const abrirCuenta = async () => {
    entra('cliente-a')
    vi.stubGlobal('confirm', () => true)
    return abrir(async () => {
      const { default: CuentaPage } = await import('@/app/cuenta/page')
      return <CuentaPage />
    })
  }
  type Pantalla = Awaited<ReturnType<typeof abrirCuenta>>
  const sigueDentro = (p: Pantalla) => {
    expect(p.alerta()).toBe(FALLO)
    expect(ir.replace).not.toHaveBeenCalled()
    expect(p.boton(boton).disabled).toBe(false)
  }

  it.each([
    ['sin red', sinRed],
    ['un 500', () => Response.json({ msg: 'x' }, { status: 500 })],
    ['un 503', () => new Response('caído', { status: 503 })],
  ])('%s: sigue en la pantalla con su sesión, se le dice, y al reintentar sale', async (_n, falla) => {
    const p = await abrirCuenta()
    red.responde = { '/logout': falla }
    await p.tocar(boton)
    sigueDentro(p)
    expect(guardada()).toBe('cliente-a')

    red.responde = {}
    await p.tocar(boton)
    expect(ir.replace).toHaveBeenCalledWith('/')
    expect(p.alerta()).toBeNull()
    expect(guardada()).toBeNull()
    expect(cambios().at(-1)).toBe(`cliente-a POST /auth/v1/logout?scope=${scope}`)
  })

  it('el servidor no contesta: a los 30 s se le dice y el botón se puede volver a tocar', async () => {
    const p = await abrirCuenta()
    red.responde = { '/logout': () => new Promise(() => {}) }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { act } = await import('react')
    await act(async () => {
      p.boton(boton).click()
      await vi.advanceTimersByTimeAsync(29_000)
    })
    expect(p.boton(boton).disabled).toBe(true)
    expect(p.alerta()).toBeNull()
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_500)))
    vi.useRealTimers()
    sigueDentro(p)
    expect(guardada()).toBe('cliente-a')
  })

  it.each([401, 403, 404])('el servidor ya la daba por cerrada (%i): sale', async (status) => {
    const p = await abrirCuenta()
    red.responde = { '/logout': () => Response.json({ msg: 'no existe' }, { status }) }
    await p.tocar(boton)
    expect(ir.replace).toHaveBeenCalledWith('/')
    expect(p.alerta()).toBeNull()
    expect(guardada()).toBeNull()
  })

  it('entró otra cuenta: como siempre, va al inicio sin aviso y la otra sigue dentro', async () => {
    const p = await abrirCuenta()
    entra('cliente-b')
    await p.tocar(boton)
    expect(ir.replace).toHaveBeenCalledWith('/')
    expect(p.alerta()).toBeNull()
    expect(guardada()).toBe('cliente-b')
    expect(cambios()).toEqual([])
  })
})

it('todos los dispositivos, y la renovación contesta 500: esta sesión se borra, pero no se da por hecho', async () => {
  entra('cliente-a', -60)
  red.responde = { 'grant_type=refresh_token': () => Response.json({ msg: 'x' }, { status: 500 }) }
  const { signOutEverywhereDevice } = await import('../sign-out')
  expect(await signOutEverywhereDevice('cliente-a')).toBe('error')
  expect(cambios().some((l) => l.includes('/logout'))).toBe(false)
})
