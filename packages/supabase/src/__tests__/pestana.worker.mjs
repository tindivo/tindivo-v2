import { createRequire, registerHooks } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'

/**
 * Una pestaña en su propio hilo: es lo único que se puede congelar a mitad de una función, como hace el sistema con un
 * proceso en segundo plano. Las cookies (`tarro`), los candados y los `BroadcastChannel` son los mismos para todos los
 * hilos. auth-js y la fábrica de la casa son los de verdad; la red se simula.
 */
const SUPABASE = '@supabase/supabase-js'
const require = createRequire(import.meta.url)
registerHooks({
  resolve(ruta, contexto, sigue) {
    if (ruta === SUPABASE) return { url: 'pestana:supabase', format: 'module', shortCircuit: true }
    const nuestro = /^\.\.?\/[^.]+$/.test(ruta) && !contexto.parentURL?.includes('node_modules')
    return sigue(nuestro ? `${ruta}.ts` : ruta, contexto)
  },
  // Node no ve los nombres que `supabase-js` reexporta de auth-js; un empaquetador, sí.
  load(url, contexto, sigue) {
    if (url !== 'pestana:supabase') return sigue(url, contexto)
    const nombres = Object.keys(require(`${SUPABASE}/dist/index.cjs`)).filter(
      (n) => n !== 'default',
    )
    const source = `import { createRequire } from 'node:module'
      export const { ${nombres} } = createRequire('${import.meta.url}')('${SUPABASE}/dist/index.cjs')`
    return { format: 'module', source, shortCircuit: true }
  },
})

const { clave, tarro, hielo } = workerData
/** `hielo[0]`: 0 suelta · 1 se congela en su próxima escritura de la sesión · 2 congelada · 3 despierta. */
const congelar = () => {
  Atomics.store(hielo, 0, 2)
  Atomics.notify(hielo, 0)
  Atomics.wait(hielo, 0, 2)
}

const cerrojo = new Int32Array(tarro, 0, 2)
const bytes = new Uint8Array(tarro, 8)
/** Una operación sobre las cookies, entera: el navegador las hace de una en una. */
function conCookies(cambia) {
  while (Atomics.compareExchange(cerrojo, 0, 0, 1) !== 0) Atomics.wait(cerrojo, 0, 1, 5)
  try {
    const texto = Buffer.from(bytes.slice(0, cerrojo[1])).toString()
    const cookies = new Map(JSON.parse(texto || '[]'))
    if (cambia) {
      cambia(cookies)
      const nuevo = Buffer.from(JSON.stringify([...cookies]))
      bytes.set(nuevo)
      cerrojo[1] = nuevo.length
    }
    return cookies
  } finally {
    Atomics.store(cerrojo, 0, 0)
    Atomics.notify(cerrojo, 0)
  }
}

globalThis.document = {
  visibilityState: 'visible',
  get cookie() {
    return [...conCookies()].map(([k, v]) => `${k}=${v}`).join('; ')
  },
  set cookie(linea) {
    const [par, ...attrs] = linea.split(';')
    const i = par.indexOf('=')
    const nombre = par.slice(0, i)
    // Ya comparó y va a escribir: aquí la para el sistema.
    if ((nombre === clave || nombre.startsWith(`${clave}.`)) && Atomics.load(hielo, 0) === 1) {
      congelar()
    }
    conCookies((cookies) => {
      if (attrs.some((a) => /^\s*max-age=0$/i.test(a))) cookies.delete(nombre)
      else cookies.set(nombre, par.slice(i + 1))
    })
  },
}
globalThis.window = {
  document: globalThis.document,
  location: { href: 'http://localhost/' },
  addEventListener: () => {},
  removeEventListener: () => {},
}

/** Los Web Locks de esta pestaña. Los reparte `pestana-congelada.test.ts`, como el navegador: congelada, no se entera. */
const pedidos = new Map()
let numero = 0
function request(nombre, opciones, tarea) {
  return new Promise((resolve, reject) => {
    const candado = numero++
    const { signal, steal, ifAvailable } = opciones
    const pedido = { nombre, tarea, resolve, reject, tomado: false }
    pedidos.set(candado, pedido)
    signal?.addEventListener('abort', () => {
      if (pedido.tomado) return
      pedidos.delete(candado)
      reject(signal.reason)
      parentPort.postMessage({ candado, nombre, pide: 'soltar' })
    })
    parentPort.postMessage({ candado, nombre, pide: 'tomar', steal, ifAvailable })
  })
}
async function tocaCandado({ candado, toca }) {
  const pedido = pedidos.get(candado)
  if (!pedido) return
  if (toca === 'robado') return pedido.reject(new DOMException('robado', 'AbortError'))
  pedido.tomado = true
  try {
    pedido.resolve(await pedido.tarea(toca === 'ocupado' ? null : { name: pedido.nombre }))
  } catch (e) {
    pedido.reject(e)
  }
  pedidos.delete(candado)
  parentPort.postMessage({ candado, nombre: pedido.nombre, pide: 'soltar' })
}
Object.defineProperty(globalThis, 'navigator', { value: { locks: { request } } })

// Las esperas de más de 30 s van diez veces más rápido, para no alargar las pruebas.
const reloj = globalThis.setTimeout
let prisa = 10
globalThis.setTimeout = (f, ms, ...resto) => reloj(f, ms > 30_000 ? ms / prisa : ms, ...resto)

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
let veces = 0
let logoutTarda = 0
let rechaza = false
function sesionDe(cuenta, id = `${cuenta}-${process.hrtime.bigint()}`) {
  const exp = Math.floor(Date.now() / 1000) + 3600 + veces++
  const datos = b64({ sub: cuenta, session_id: id, exp })
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${datos}.${b64('firma')}`,
    refresh_token: `${id}|${veces}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    user: { id: cuenta, aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '' },
  }
}
globalThis.fetch = async (entrada, init) => {
  const url = new URL(entrada)
  if (url.pathname.endsWith('/logout')) {
    await new Promise((r) => reloj(r, logoutTarda))
    return new Response(null, { status: 204 })
  }
  const cuerpo = JSON.parse(String(init.body))
  if (url.searchParams.get('grant_type') === 'password') {
    return Response.json(sesionDe(cuerpo.email))
  }
  if (rechaza) return Response.json({ code: 'refresh_token_not_found' }, { status: 400 })
  const id = cuerpo.refresh_token.split('|')[0]
  return Response.json(sesionDe(id.slice(0, id.lastIndexOf('-')), id))
}
// auth-js avisa de que hay varios clientes con la misma clave: aquí es a propósito.
console.warn = () => {}

parentPort.on('message', (m) => {
  if (m.toca) void tocaCandado(m)
})
const { createTindivoBrowserClient } = await import('../client-helpers')
const { closeLocalSession, signOutLocal } = await import('../sign-out-local')
const { signInErrorMessage } = await import('../sign-in-error')
const cliente = createTindivoBrowserClient({
  url: 'http://auth.test',
  anonKey: 'anon',
  storageKey: clave,
})
const { auth } = cliente
const eventos = []
auth.onAuthStateChange((_e, s) => {
  eventos.push(s?.user.id ?? null)
})
await auth.getSession()

const ordenes = {
  entrar: async (cuenta) => {
    const { error } = await auth.signInWithPassword({ email: cuenta, password: 'x' })
    if (!error) return null
    return { name: error.name, status: error.status, texto: signInErrorMessage(error) }
  },
  salir: (cuenta) => closeLocalSession(cliente, cuenta),
  salirDeAqui: async (cuenta) => (await signOutLocal(cliente, cuenta)).error?.status ?? null,
  renovar: async () => {
    const { data, error } = await auth.refreshSession()
    return { quien: data.session?.user.id ?? null, error: error?.name ?? null }
  },
  /** Dos a la vez con el mismo token, como cuando coinciden un clic y volver a la pestaña. */
  renovarDos: async () => {
    const token = (await auth.getSession()).data.session.refresh_token
    const dos = await Promise.all([auth._callRefreshToken(token), auth._callRefreshToken(token)])
    return dos.map((r) => r.error?.status ?? null)
  },
  logoutTarda: async (ms) => {
    logoutTarda = Number(ms)
  },
  sinPrisa: async () => {
    prisa = 1
  },
  rechazar: async () => {
    rechaza = true
  },
  quien: async () => (await auth.getSession()).data.session?.user.id ?? null,
  ultimoAviso: async () => eventos.at(-1),
  // Ahora mismo, tenga lo que tenga a medias: no se entera de nada hasta que la despierten.
  congelar: async () => congelar(),
}
parentPort.on('message', ({ id, orden, dato }) => {
  if (!orden) return
  ordenes[orden](dato).then(
    (respuesta) => parentPort.postMessage({ id, respuesta }),
    (e) => parentPort.postMessage({ id, fallo: String(e) }),
  )
})
parentPort.postMessage({ lista: true })
