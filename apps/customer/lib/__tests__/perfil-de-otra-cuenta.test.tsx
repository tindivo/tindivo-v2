// @vitest-environment jsdom
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedAddress } from '@/lib/address-record'
import {
  cambios,
  entra,
  guardada,
  montarNavegador,
  pausa,
  red,
  reposar,
  sesionDe,
} from './navegador'

/**
 * El celular, las direcciones y el nombre se guardan en la cuenta con la que se abrió la hoja, o en ninguna (CA-ACC-12).
 * Son las hojas de verdad; se simulan la red, el mapa y la sesión que otra pestaña deja en las cookies.
 */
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
  default: (p: { children: ReactNode; href: string }) => <a href={p.href}>{p.children}</a>,
}))
vi.mock('@/components/map-picker', () => ({
  MapPicker: (p: { onChange: (c: { lat: number; lng: number }, a: number) => void }) => (
    <button type="button" onClick={() => p.onChange({ lat: -9.17, lng: -78.28 }, 8)}>
      Poner el punto
    </button>
  ),
}))

const NO_SE_ENVIO = 'No se envió: entró otra cuenta. Entra con la tuya.'
const direccion = (id: string, is_default: boolean): SavedAddress => ({
  id,
  label: id,
  line: `Jr. Lima ${id} 123`,
  reference: 'Al frente del parque, puerta azul',
  is_default,
  coordinates_lat: -9.17,
  coordinates_lng: -78.28,
  location_accuracy_m: 8,
  location_confirmed_at: '2026-01-01T00:00:00Z',
})
const CASA = direccion('casa', true)
const TRABAJO = direccion('trabajo', false)
const PERFIL = { full_name: 'Ana', phone: '987654321', phone_verified_at: '2026-01-01T00:00:00Z' }

let cerrar: () => void = () => {}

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
    await reposar(60)
  })
  cerrar = () => {
    act(() => raiz.unmount())
    caja.remove()
  }
  const botones = () =>
    [...document.querySelectorAll('button')].filter((b) => !b.closest('[inert]'))
  const boton = (texto: string) => {
    const dice = (b: HTMLButtonElement) => (b.ariaLabel ?? b.textContent ?? '').trim()
    const b =
      botones().find((x) => dice(x) === texto) ?? botones().find((x) => dice(x).includes(texto))
    if (!b) throw new Error(`no hay botón «${texto}»: ${document.body.textContent}`)
    return b
  }
  return {
    hay: (texto: string) => botones().some((b) => b.textContent?.includes(texto)),
    texto: () => document.body.textContent ?? '',
    alerta: () =>
      [...document.querySelectorAll('[role=alert]')].filter((e) => !e.closest('[inert]')).at(-1)
        ?.textContent ?? null,
    espera: () => act(async () => void (await reposar(60))),
    hace: (que: () => void) =>
      act(async () => {
        que()
        await reposar(60)
      }),
    tocar: (texto: string) =>
      act(async () => {
        boton(texto).click()
        await reposar(60)
      }),
    escribir: (donde: string, texto: string) =>
      act(async () => {
        const campo = [...document.querySelectorAll<HTMLInputElement>('input,textarea')].find(
          (c) => !c.closest('[inert]') && c.placeholder.includes(donde),
        )
        if (!campo) throw new Error(`no hay campo «${donde}»`)
        const base = campo.tagName === 'INPUT' ? HTMLInputElement : HTMLTextAreaElement
        Object.getOwnPropertyDescriptor(base.prototype, 'value')?.set?.call(campo, texto)
        campo.dispatchEvent(new Event('input', { bubbles: true }))
        await reposar(60)
      }),
  }
}
type Pantalla = Awaited<ReturnType<typeof abrir>>

const deB = () => cambios().filter((l) => l.startsWith('cliente-b') && !l.includes('/logout'))
const deA = (ruta: string) => cambios().filter((l) => l.startsWith('cliente-a') && l.includes(ruta))

/** Nada salió con la cuenta de B, se dice, y un toque cierra la de B y lleva a entrar. */
async function noSeEscribe(p: Pantalla, next = '/') {
  expect(deB()).toEqual([])
  expect(p.alerta()).toBe(NO_SE_ENVIO)
  expect(guardada()).toBe('cliente-b')
  await p.tocar('Cambiar de cuenta')
  expect(guardada()).toBeNull()
  expect(ir.replace.mock.calls).toEqual([[`/entrar?next=${encodeURIComponent(next)}`]])
}

beforeEach(() => {
  montarNavegador()
  ir.replace.mockClear()
  red.responde = {
    '/customer/phone/send-code': () => Response.json({ data: { sent: true, channel: 'sms' } }),
    '/customer/phone/verify': () => Response.json({ verified: true }),
    '/rest/v1/customer_profiles': () => Response.json([PERFIL]),
    '/rest/v1/customer_addresses': (_url, init) =>
      (init.method ?? 'GET') === 'GET'
        ? Response.json([CASA, TRABAJO])
        : Response.json([{ id: 'x' }]),
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }))
  entra('cliente-a')
})
afterEach(async () => {
  cerrar()
  cerrar = () => {}
  await reposar()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('el código del celular, en el checkout', () => {
  const alVerificar = vi.fn()
  const abrirHoja = () =>
    abrir(async () => {
      alVerificar.mockClear()
      const { OtpVerificationSheet } = await import('@/components/otp-verification-sheet')
      return (
        <OtpVerificationSheet
          open
          owner="cliente-a"
          phone="987654321"
          onVerified={alVerificar}
          onClose={() => {}}
        />
      )
    })

  it('B entra antes de escribir el código: no se verifica en la suya', async () => {
    const p = await abrirHoja()
    entra('cliente-b')
    await p.escribir('— —', '123456')
    expect(alVerificar).not.toHaveBeenCalled()
    await noSeEscribe(p)
  })

  it('B ya había entrado cuando se abre: ni se manda el código', async () => {
    entra('cliente-b')
    const p = await abrirHoja()
    await noSeEscribe(p)
  })

  it('sin nadie más se verifica (control)', async () => {
    const p = await abrirHoja()
    await p.escribir('— —', '123456')
    expect(deA('/phone/verify')).toHaveLength(1)
    expect(alVerificar).toHaveBeenCalledTimes(1)
  })
})

describe('las direcciones, en el checkout', () => {
  const alGuardar = vi.fn()
  const abrirHoja = () =>
    abrir(async () => {
      alGuardar.mockClear()
      const { AddressSelectorSheet } = await import(
        '@/features/checkout/components/address-selector-sheet'
      )
      return (
        <AddressSelectorSheet
          open
          owner="cliente-a"
          addresses={[CASA]}
          addressId="casa"
          onSelect={() => {}}
          onSaved={alGuardar}
          onClose={() => {}}
        />
      )
    })

  it.each([
    ['nueva', 'Agregar nueva dirección', 'Guardar dirección'],
    ['cambiada', 'Editar', 'Guardar cambios'],
  ])('%s: B entra antes de guardar', async (_n, abre, guarda) => {
    const p = await abrirHoja()
    await p.tocar(abre)
    if (abre !== 'Editar') {
      await p.tocar('Poner el punto')
      await p.escribir('Jr. Sucre', 'Jr. Sucre 412')
      await p.escribir('Frente a', 'Frente a la bodega, puerta azul')
    }
    entra('cliente-b')
    await p.tocar(guarda)
    expect(alGuardar).not.toHaveBeenCalled()
    await noSeEscribe(p)
  })
})

describe('en Mi cuenta', () => {
  const abrirCuenta = () =>
    abrir(async () => {
      const { default: CuentaPage } = await import('@/app/cuenta/page')
      return <CuentaPage />
    })

  it.each<[string, (p: Pantalla) => Promise<void>, string]>([
    ['cambiar una dirección', async (p) => p.tocar('Editar'), 'Guardar cambios'],
    [
      'agregar una dirección',
      async (p) => {
        await p.tocar('Añadir otra dirección')
        await p.tocar('Poner el punto')
        await p.escribir('Jr. Sucre', 'Jr. Sucre 412')
        await p.escribir('Frente a', 'Frente a la bodega, puerta azul')
      },
      'Guardar dirección',
    ],
    ['eliminar una dirección', async (p) => p.tocar('Editar'), 'Eliminar dirección'],
    ['marcar la principal', async () => {}, 'Hacer predeterminada'],
  ])('%s: B entra antes', async (_n, prepara, boton) => {
    const p = await abrirCuenta()
    await prepara(p)
    entra('cliente-b')
    await p.tocar(boton)
    expect(p.texto()).not.toContain('Dirección eliminada')
    expect(p.texto()).not.toContain('Dirección predeterminada actualizada')
    await noSeEscribe(p, boton.startsWith('Guardar') ? '/' : '/cuenta')
  })

  it('el nombre: B entra antes de guardar', async () => {
    const p = await abrirCuenta()
    await p.tocar('Editar perfil')
    await p.escribir('Tu nombre', 'Ana María')
    entra('cliente-b')
    await p.tocar('Guardar cambios')
    await noSeEscribe(p)
  })

  it('el nombre: B entra mientras se guarda el de A, y el suyo no cambia', async () => {
    const p = await abrirCuenta()
    await p.tocar('Editar perfil')
    await p.escribir('Tu nombre', 'Ana María')
    const perfil = pausa<Response>()
    red.responde['/customer/profile'] = () => perfil.espera
    await p.tocar('Guardar cambios')
    expect(deA('PUT /customer/profile')).toHaveLength(1)
    entra('cliente-b')
    perfil.soltar(Response.json({ data: {} }))
    await p.espera()
    expect(deB()).toEqual([])
  })

  it('verificar el celular: B entró antes de abrir la hoja', async () => {
    red.responde['/rest/v1/customer_profiles'] = () =>
      Response.json([{ ...PERFIL, phone_verified_at: null }])
    const p = await abrirCuenta()
    entra('cliente-b')
    await p.tocar('Verificar')
    await noSeEscribe(p)
  })

  it('marcar la principal: B entra entre las dos escrituras', async () => {
    const p = await abrirCuenta()
    const primera = pausa<Response>()
    red.responde = { '/rest/v1/customer_addresses': () => primera.espera }
    await p.tocar('Hacer predeterminada')
    entra('cliente-b')
    primera.soltar(Response.json([{ id: 'x' }]))
    await p.espera()
    await noSeEscribe(p, '/cuenta')
  })

  it('sin nadie más todo se guarda, y cada escritura nombra a su dueño (control)', async () => {
    red.responde['grant_type=refresh_token'] = () => Response.json(sesionDe('cliente-a'))
    const p = await abrirCuenta()
    await p.tocar('Hacer predeterminada')
    await p.tocar('Editar perfil')
    await p.escribir('Tu nombre', 'Ana María')
    await p.tocar('Guardar cambios')
    await p.tocar('Editar')
    await p.tocar('Guardar cambios')
    await p.tocar('Editar')
    await p.tocar('Eliminar dirección')
    expect(deA('PUT /customer/profile')).toHaveLength(1)
    expect(deA('PUT /auth/v1/user')).toHaveLength(1)
    const filas = deA('/customer_addresses')
    expect(filas.length).toBeGreaterThanOrEqual(4)
    for (const f of filas) expect(f).toContain('user_id=eq.cliente-a')
    expect(p.alerta()).toBeNull()
  })
})

describe('la dirección de arriba, en el inicio', () => {
  const abrirBarra = async () => {
    const p = await abrir(async () => {
      const { AddressBar } = await import('@/components/address-bar')
      return <AddressBar />
    })
    await p.tocar('Cambiar dirección de entrega')
    return p
  }
  it('B entra con la hoja abierta: su libreta no cambia', async () => {
    const p = await abrirBarra()
    entra('cliente-b')
    await p.tocar('trabajo')
    await noSeEscribe(p)
  })
  it('sin nadie más se cambia (control)', async () => {
    const p = await abrirBarra()
    await p.tocar('trabajo')
    expect(deA('/customer_addresses')).toHaveLength(2)
    expect(p.alerta()).toBeNull()
  })
})

describe('al completar los datos después de entrar', () => {
  const abrirPaso = (step: 'google-name' | 'phone' | 'address') =>
    abrir(async () => {
      const { AuthOnboardingSheet } = await import(
        '@/components/auth-onboarding/auth-onboarding-sheet'
      )
      const { useOnboarding } = await import('@/lib/onboarding-store')
      useOnboarding.getState().openSheet({ step, path: 'google', fullName: 'Ana' })
      return <AuthOnboardingSheet />
    })
  /** Esta pestaña se entera de que la sesión es de B. */
  const seEntera = async (p: Pantalla) => {
    const { getSupabaseBrowser } = await import('@/lib/supabase/client')
    entra('cliente-b')
    await p.hace(() => void getSupabaseBrowser().auth.refreshSession())
  }

  it.each<[string, 'google-name' | 'phone' | 'address', (p: Pantalla) => Promise<void>, string]>([
    ['el nombre', 'google-name', async () => {}, 'Continuar'],
    ['el celular', 'phone', (p) => p.escribir('9 —', '987654321'), 'Enviar código por SMS'],
    [
      'la dirección',
      'address',
      async (p) => {
        await p.tocar('Poner el punto')
        await p.escribir('Jr. Sucre', 'Jr. Sucre 412')
        await p.escribir('Frente a', 'Frente a la bodega, puerta azul')
      },
      'Guardar y empezar a pedir',
    ],
  ])('%s: B entra antes, y al enterarse esta pestaña ya no deja enviarlo', async (_n, paso, llena, boton) => {
    red.responde['grant_type=refresh_token'] = () => Response.json(sesionDe('cliente-b'))
    const p = await abrirPaso(paso)
    await llena(p)
    await seEntera(p)
    await expect(p.tocar(boton)).rejects.toThrow('no hay botón')
    await noSeEscribe(p)
  })

  it('el código: B entra después de que se mandó', async () => {
    const p = await abrirPaso('phone')
    await p.escribir('9 —', '987654321')
    await p.tocar('Enviar código por SMS')
    entra('cliente-b')
    await p.escribir('— —', '123456')
    await noSeEscribe(p)
  })

  it('traer el número de otra cuenta: B entra antes de aceptarlo', async () => {
    red.responde['/customer/phone/send-code'] = () =>
      Response.json(
        { code: 'conflict', title: 'x', status: 409, transfer: { challengeId: 'reto' } },
        { status: 409 },
      )
    const p = await abrirPaso('phone')
    await p.escribir('9 —', '987654321')
    await p.tocar('Enviar código por SMS')
    entra('cliente-b')
    await p.tocar('Usar en esta cuenta')
    await noSeEscribe(p)
  })
})
