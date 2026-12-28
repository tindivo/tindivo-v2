// @vitest-environment jsdom
import type { ReactElement, ReactNode } from 'react'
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
  suscribir,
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
  default: (p: { children: ReactNode; href: string; onClick?: () => void }) => (
    <a
      href={p.href}
      onClick={(e) => {
        e.preventDefault()
        p.onClick?.()
      }}
    >
      {p.children}
    </a>
  ),
}))
vi.mock('@/components/address-sheet', () => ({ AddressSheet: () => null }))
vi.mock('@/components/gates/phone-gate-modal', () => ({ PhoneGateModal: () => null }))

/** Un envío sin respuesta de cada cuenta. */
const PENDIENTE = 'tindivo-pedido-pendiente'
const dejarPendientes = () =>
  localStorage.setItem(
    PENDIENTE,
    JSON.stringify(
      Object.fromEntries(
        ['cliente-a', 'cliente-b'].map((c) => [
          c,
          { key: `clave-${c}`, sends: [{ bag: 'x', at: Date.now() }] },
        ]),
      ),
    ),
  )
const conPendiente = () => Object.keys(JSON.parse(localStorage.getItem(PENDIENTE) ?? '{}'))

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

async function abrirCuenta(cuenta = 'cliente-a') {
  entra(cuenta)
  vi.stubGlobal('confirm', () => true)
  return abrir(async () => {
    const { default: CuentaPage } = await import('@/app/cuenta/page')
    return <CuentaPage />
  })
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
  const abrirPanel = (estricto = false) =>
    abrir(async () => {
      const { StrictMode } = await import('react')
      const { DeleteAccountPanel } = await import(
        '@/features/account/components/delete-account-panel'
      )
      const panel = <DeleteAccountPanel />
      return estricto ? <StrictMode>{panel}</StrictMode> : panel
    })

  /** Lo que ve quien está dentro cuando la página se abrió con otra cuenta: de quién es la suya, y nada que confirmar. */
  const esDeOtra = (p: Awaited<ReturnType<typeof abrir>>, dentro: string) => {
    expect(p.alerta()).toContain('No borramos nada: ahora está abierta la cuenta de')
    expect(p.alerta()).toContain(`${dentro}@correo.pe`)
    expect(p.caja.querySelector('input')).toBeNull()
    expect(p.caja.querySelector('a[href="/cuenta"]')).not.toBeNull()
    expect(cambios()).toEqual([])
    expect(guardada()).toBe(dentro)
  }

  it('B entra en otra pestaña antes de confirmar: no se envía nada, B sigue dentro y se le dice', async () => {
    entra('cliente-a')
    const p = await abrirPanel()
    expect(p.caja.textContent).toContain('Vas a borrar la cuenta de cliente-a@correo.pe')
    await p.escribir('BORRAR')
    entra('cliente-b')
    await p.tocar(BORRAR)
    esDeOtra(p, 'cliente-b')
    // Recargar tampoco: la página sigue siendo de quien la abrió, aunque entrara directo.
    esDeOtra(await abrirPanel(), 'cliente-b')
  })

  it('sin correo se dice en qué termina, bien escrito', async () => {
    entra('cliente-sin-correo-a1b2', undefined, '')
    const p = await abrirPanel()
    expect(p.caja.textContent).toContain('Vas a borrar la cuenta terminada en a1b2. Esto no se')
    entra('cliente-sin-correo-c3d4', undefined, '')
    const otra = await abrirPanel()
    expect(otra.alerta()).toBe('No borramos nada: ahora está abierta la cuenta terminada en c3d4.')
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
    dejarPendientes()
    const p = await abrirPanel()
    await p.escribir('BORRAR')
    await p.tocar(BORRAR)
    expect(borrado()).toEqual(['cliente-a DELETE /customer/account'])
    expect(guardada()).toBeNull()
    expect(conPendiente()).toEqual(['cliente-b'])
    expect(p.caja.textContent).toContain('Listo: tu cuenta se borró')
  })

  describe('desde «Borrar mi cuenta», en Mi cuenta', () => {
    type Pantalla = Awaited<ReturnType<typeof abrir>>
    /** jsdom no navega: el toque deja la dirección y el panel se abre aparte, en la misma pestaña. */
    const tocarEnlace = async (p: Pantalla) => {
      const enlace = p.caja.querySelector<HTMLElement>('a[href^="/borrar-cuenta"]')
      if (!enlace) throw new Error('no hay enlace a /borrar-cuenta')
      history.pushState(null, '', enlace.getAttribute('href'))
    }
    /** Escribe la dirección o llega desde la ficha de Google Play. */
    const vaDirecto = () => history.pushState(null, '', '/borrar-cuenta')
    const confirmar = async (estricto = false) => {
      const p = await abrirPanel(estricto)
      await p.escribir('BORRAR')
      await p.tocar(BORRAR)
      return p
    }

    it.each([
      ['antes de tocarlo', true],
      ['antes de abrirse el panel', false],
    ])('B entra %s: no se envía nada y B sigue dentro', async (_n, antes) => {
      const cuenta = await abrirCuenta()
      if (antes) entra('cliente-b')
      await tocarEnlace(cuenta)
      if (!antes) entra('cliente-b')
      esDeOtra(await abrirPanel(), 'cliente-b')
      // React repite el efecto en desarrollo.
      esDeOtra(await abrirPanel(true), 'cliente-b')
    })

    it('sin nadie más se borra la suya (control)', async () => {
      await tocarEnlace(await abrirCuenta())
      await confirmar()
      expect(borrado()).toEqual(['cliente-a DELETE /customer/account'])
    })

    const sinAlmacenamiento = () => {
      for (const metodo of ['getItem', 'setItem', 'removeItem'] as const) {
        vi.spyOn(Storage.prototype, metodo).mockImplementation(() => {
          throw new DOMException('bloqueado', 'SecurityError')
        })
      }
    }
    const adelante = async () => {
      history.back()
      await reposar()
      history.forward()
      await reposar()
    }
    it.each([
      ['recarga', () => {}],
      ['vuelve con «adelante»', adelante],
      ['la abre en una pestaña nueva', () => sessionStorage.clear()],
      ['recarga sin almacenamiento', sinAlmacenamiento],
    ])('A abre el panel y lo deja; B entra y %s: no se borra ninguna, y B borra la suya desde su Cuenta', async (_n, hace) => {
      await tocarEnlace(await abrirCuenta())
      await abrirPanel()
      entra('cliente-b')
      await hace()
      esDeOtra(await abrirPanel(), 'cliente-b')

      await tocarEnlace(await abrirCuenta('cliente-b'))
      const p = await confirmar()
      expect(p.caja.textContent).toContain('Listo: tu cuenta se borró')
      expect(borrado()).toEqual(['cliente-b DELETE /customer/account'])
    })

    it('A lo abrió antes y sale; B entra y va directo: se le enseña la suya y borra esa', async () => {
      const cuenta = await abrirCuenta()
      await tocarEnlace(cuenta)
      await cuenta.tocar('Cerrar sesión')
      entra('cliente-b')
      vaDirecto()
      const p = await abrirPanel()
      expect(p.caja.textContent).toContain('Vas a borrar la cuenta de cliente-b@correo.pe')
      await p.escribir('BORRAR')
      await p.tocar(BORRAR)
      expect(borrado()).toEqual(['cliente-b DELETE /customer/account'])
    })

    it('la sesión de A se cerró: iniciar sesión desde aquí no suelta de quién era la página', async () => {
      await tocarEnlace(await abrirCuenta())
      sinSesion()
      const p = await abrirPanel()
      const next = new URL(p.caja.querySelector('a')?.href ?? '').searchParams.get('next')
      expect(next).toBe(location.pathname + location.hash)
      entra('cliente-b')
      esDeOtra(await abrirPanel(), 'cliente-b')
    })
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
    dejarPendientes()
    red.responde = { '/logout': falla }
    await p.tocar(boton)
    sigueDentro(p)
    expect(guardada()).toBe('cliente-a')
    expect(conPendiente()).toEqual(['cliente-a', 'cliente-b'])

    red.responde = {}
    await p.tocar(boton)
    expect(ir.replace).toHaveBeenCalledWith('/')
    expect(p.alerta()).toBeNull()
    expect(guardada()).toBeNull()
    // El envío sin respuesta se queda: al volver a entrar, confirmar no repite el pedido.
    expect(conPendiente()).toEqual(['cliente-a', 'cliente-b'])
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

  /** Sin una sesión que valga, aquí ya se salió; de los demás aparatos, no. */
  const segunCuales = (p: Pantalla) => {
    if (scope === 'global') {
      expect(p.alerta()).toContain(
        'No pudimos cerrar tus otros celulares. Entra otra vez y repítelo.',
      )
      expect(p.alerta()).not.toContain('internet')
      expect(p.caja.querySelector('[role=alert] a')?.getAttribute('href')).toBe(
        '/entrar?next=/cuenta',
      )
      expect(ir.replace).not.toHaveBeenCalled()
    } else {
      expect(ir.replace).toHaveBeenCalledWith('/')
      expect(p.alerta()).toBeNull()
    }
    // También para «Entrar»: con la sesión guardada, /entrar devuelve a Cuenta en vez de pedirla.
    expect(guardada()).toBeNull()
  }

  it.each([
    [401, 'bad_jwt'],
    [403, 'session_not_found'],
    [403, 'user_not_found'],
    [404, 'user_not_found'],
  ])('el servidor ya no la acepta (%i %s): solo vale en este', async (status, error_code) => {
    const p = await abrirCuenta()
    const no = () => Response.json({ error_code, msg: 'x' }, { status })
    red.responde = { '/auth/v1/user': no, '/logout': no }
    await p.tocar(boton)
    segunCuales(p)
  })

  it('ya se cerró en otra pestaña: solo vale en este', async () => {
    const p = await abrirCuenta()
    dejarPendientes()
    sinSesion()
    await p.tocar(boton)
    segunCuales(p)
    expect(conPendiente()).toEqual(['cliente-a', 'cliente-b'])
    expect(cambios().some((l) => l.includes('/logout'))).toBe(false)
  })

  it('venció y la renovación contesta 400: solo vale en este', async () => {
    const p = await abrirCuenta()
    entra('cliente-a', -60)
    red.responde = {
      'grant_type=refresh_token': () =>
        Response.json({ error_code: 'refresh_token_not_found', msg: 'x' }, { status: 400 }),
    }
    await p.tocar(boton)
    segunCuales(p)
  })

  it('lo que quedó a medias al entrar se olvida al salir, pero no si entró otra cuenta', async () => {
    const { saveOnboardingResume, readOnboardingResume } = await import('../onboarding-store')
    saveOnboardingResume('/pedir')
    const p = await abrirCuenta()
    entra('cliente-b')
    await p.tocar(boton)
    expect(ir.replace).toHaveBeenCalledWith('/')
    expect(readOnboardingResume()?.next).toBe('/pedir')
    entra('cliente-a')
    await p.tocar(boton)
    expect(readOnboardingResume()).toBeNull()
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

it.each([
  401, 403, 404,
])('todos, y el servidor reconoce la sesión pero luego rechaza el cierre (%i): no se da por hecho', async (status) => {
  entra('cliente-a')
  red.responde = { '/logout': () => Response.json({ error_code: 'x', msg: 'x' }, { status }) }
  const { signOutEverywhereDevice } = await import('../sign-out')
  expect(await signOutEverywhereDevice('cliente-a')).toBe('unconfirmed')
  expect(cambios().at(-1)).toBe('cliente-a POST /auth/v1/logout?scope=global')
  expect(guardada()).toBeNull()
})

it('todos, el servidor ya no la acepta y B entra mientras se cierra la de aquí: la de B no se toca', async () => {
  entra('cliente-a')
  const cierre = pausa<Response>()
  red.responde = {
    '/auth/v1/user': () => Response.json({ error_code: 'bad_jwt', msg: 'x' }, { status: 401 }),
    '/logout': () => cierre.espera,
  }
  const { signOutEverywhereDevice } = await import('../sign-out')
  const fin = signOutEverywhereDevice('cliente-a')
  await vi.waitFor(() => expect(cambios()).toEqual(['cliente-a POST /auth/v1/logout?scope=local']))
  entra('cliente-b')
  cierre.soltar(Response.json({ error_code: 'bad_jwt', msg: 'x' }, { status: 401 }))
  expect(await fin).toBe('stale')
  expect(guardada()).toBe('cliente-b')
})

it('todos, el servidor ya no la acepta y la de aquí no se pudo cerrar: sigue dentro y el aviso es el de la red', async () => {
  entra('cliente-a')
  red.responde = {
    '/auth/v1/user': () => Response.json({ error_code: 'bad_jwt', msg: 'x' }, { status: 401 }),
    '/logout': () => Promise.reject(new TypeError('Failed to fetch')),
  }
  const { signOutEverywhereDevice } = await import('../sign-out')
  expect(await signOutEverywhereDevice('cliente-a')).toBe('error')
  expect(guardada()).toBe('cliente-a')
})

it('todos, y el servidor ya no la acepta: este navegador deja de recibir avisos', async () => {
  entra('cliente-a')
  suscribir()
  red.responde = {
    '/auth/v1/user': () => Response.json({ error_code: 'bad_jwt', msg: 'x' }, { status: 401 }),
  }
  const { signOutEverywhereDevice } = await import('../sign-out')
  expect(await signOutEverywhereDevice('cliente-a')).toBe('unconfirmed')
  await vi.waitFor(() => expect(red.viva).toBeNull())
})

it('todos los dispositivos, y la renovación contesta 500: esta sesión se borra, pero no se da por hecho', async () => {
  entra('cliente-a', -60)
  red.responde = { 'grant_type=refresh_token': () => Response.json({ msg: 'x' }, { status: 500 }) }
  const { signOutEverywhereDevice } = await import('../sign-out')
  expect(await signOutEverywhereDevice('cliente-a')).toBe('unconfirmed')
  expect(cambios().some((l) => l.includes('/logout'))).toBe(false)
})

it.each([
  ['sin red', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['un 500', () => Response.json({ msg: 'x' }, { status: 500 })],
])('todos, y al preguntar por la sesión hay %s: el aviso es el de la red', async (_n, falla) => {
  entra('cliente-a')
  red.responde = { '/auth/v1/user': falla }
  const { signOutEverywhereDevice } = await import('../sign-out')
  expect(await signOutEverywhereDevice('cliente-a')).toBe('error')
  expect(guardada()).toBe('cliente-a')
})

it('todos, y la sesión se cierra en otra pestaña durante la baja de avisos: no se da por hecho', async () => {
  entra('cliente-a')
  const baja = pausa<Response>()
  red.responde = { '/push/subscriptions': () => baja.espera }
  const { signOutEverywhereDevice } = await import('../sign-out')
  const fin = signOutEverywhereDevice('cliente-a')
  await vi.waitFor(() => expect(cambios()).toHaveLength(1))
  sinSesion()
  baja.soltar(new Response(null, { status: 204 }))
  expect(await fin).toBe('unconfirmed')
})

it.each([
  ['la baja de avisos', '/push/subscriptions', 1],
  ['la pregunta por la sesión', '/auth/v1/user', 0],
])('ya se dijo que no se pudo y %s contesta después: no se cierra ni se quita nada más', async (_n, ruta, enviados) => {
  entra('cliente-a')
  const tarde = pausa<Response>()
  red.responde = { [ruta]: () => tarde.espera }
  const { signOutEverywhereDevice } = await import('../sign-out')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const fin = signOutEverywhereDevice('cliente-a')
  await vi.advanceTimersByTimeAsync(30_500)
  expect(await fin).toBe('error')
  vi.useRealTimers()
  tarde.soltar(Response.json({ id: 'cliente-a' }))
  await reposar(60)
  expect(cambios()).toHaveLength(enviados)
  expect(guardada()).toBe('cliente-a')
})

it('todos, y la pregunta por la sesión se queda colgada: a los 30 s se dice y el reintento no espera detrás', async () => {
  entra('cliente-a')
  red.responde = { '/auth/v1/user': () => new Promise(() => {}) }
  const { signOutEverywhereDevice } = await import('../sign-out')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const fin = signOutEverywhereDevice('cliente-a')
  await vi.advanceTimersByTimeAsync(30_500)
  expect(await fin).toBe('error')
  vi.useRealTimers()

  red.responde = {}
  expect(await Promise.race([signOutEverywhereDevice('cliente-a'), reposar(2_000)])).toBe('ok')
  expect(cambios().at(-1)).toBe('cliente-a POST /auth/v1/logout?scope=global')
  expect(guardada()).toBeNull()
})

describe('todos, y falla la baja de los avisos de todos los equipos', () => {
  const AVISO =
    'Cerramos tu sesión, pero no pudimos apagar los avisos en todos tus equipos. Entra de nuevo e inténtalo otra vez.'
  const BAJA = '/push/subscriptions'
  const no = () => Response.json({ code: 'internal', title: 'x', status: 500 }, { status: 500 })

  it.each<[string, () => Promise<Response> | Response]>([
    ['sin red', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['el servidor no pudo borrarlos', no],
  ])('%s: ya salió, y el aviso se queda hasta que lo toque', async (_n, respuesta) => {
    const p = await abrirCuenta()
    red.responde = { [BAJA]: respuesta }
    await p.tocar('Perdí mi teléfono')
    expect(guardada()).toBeNull()
    expect(cambios().at(-1)).toBe('cliente-a POST /auth/v1/logout?scope=global')
    const { act } = await import('react')
    for (const ms of [0, 2_500]) {
      await act(async () => void (await reposar(ms)))
      expect(p.caja.querySelector('[role=alert] p')?.textContent).toBe(AVISO)
      expect(p.caja.querySelector('[role=alert] a')?.getAttribute('href')).toBe(
        '/entrar?next=/cuenta',
      )
      // Lo de la cuenta ya no está, y nada se lo lleva a otra pantalla.
      expect(p.caja.textContent).toBe(`${AVISO}Entrar`)
      expect(ir.replace).not.toHaveBeenCalled()
    }
  })

  it('entró de nuevo y lo repite: sale sin aviso', async () => {
    const p = await abrirCuenta()
    red.responde = { [BAJA]: no }
    await p.tocar('Perdí mi teléfono')
    red.responde = {}
    entra('cliente-a')
    const otra = await abrirCuenta()
    await otra.tocar('Perdí mi teléfono')
    expect(ir.replace).toHaveBeenLastCalledWith('/')
    expect(otra.alerta()).toBeNull()
  })

  it('si tampoco se cerró la sesión, no se dice que se cerró', async () => {
    const p = await abrirCuenta()
    red.responde = { [BAJA]: no, '/logout': no }
    await p.tocar('Perdí mi teléfono')
    expect(p.alerta()).toBe('No pudimos cerrar tu sesión. Revisa tu internet e inténtalo de nuevo.')
    expect(guardada()).toBe('cliente-a')
  })

  it('«Cerrar sesión» solo en este no avisa de los demás equipos', async () => {
    suscribir()
    const p = await abrirCuenta()
    red.responde = { [BAJA]: no }
    await p.tocar('Cerrar sesión')
    expect(p.alerta()).toBeNull()
    expect(ir.replace).toHaveBeenCalledWith('/')
  })
})
