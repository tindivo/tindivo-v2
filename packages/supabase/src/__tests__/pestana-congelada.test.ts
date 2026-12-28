import { Worker } from 'node:worker_threads'
import { stringFromBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, expect, it } from 'vitest'

/**
 * CAX-B-007: el sistema para el proceso de una pestaña en CUALQUIER instrucción, también entre comparar la sesión
 * guardada y escribir encima. Cada pestaña es un hilo (`pestana.worker.mjs`): congelar uno no para a los demás.
 *
 * Los Web Locks los reparte esta prueba según la norma, también a una pestaña congelada. Los de Node 24 no sirven entre
 * hilos: con competencia dan el mismo a dos, y al cerrar un hilo tumban el proceso.
 */
const CLAVE = 'tindivo-negocios-auth'
const TURNO = `tindivo:${CLAVE}:write`

let tarro: SharedArrayBuffer
let abiertas: Worker[] = []

type Pide = {
  nombre: string
  candado: number
  avisar: (toca: 'dado' | 'ocupado' | 'robado') => void
}
let duenos = new Map<string, Pide>()
let colas = new Map<string, Pide[]>()
const repartir = (nombre: string) => {
  const sigue = duenos.has(nombre) ? undefined : colas.get(nombre)?.shift()
  if (!sigue) return
  duenos.set(nombre, sigue)
  sigue.avisar('dado')
}
function tomar(quien: Pide, { steal = false, ifAvailable = false } = {}) {
  const { nombre } = quien
  const dueno = duenos.get(nombre)
  if (ifAvailable && (dueno || colas.get(nombre)?.length)) return quien.avisar('ocupado')
  const cola = colas.get(nombre) ?? []
  colas.set(nombre, steal ? [quien, ...cola] : [...cola, quien])
  if (steal && dueno) {
    duenos.delete(nombre)
    dueno.avisar('robado')
  }
  repartir(nombre)
}
function soltar(nombre: string, es: (p: Pide) => boolean) {
  const dueno = duenos.get(nombre)
  if (dueno && es(dueno)) duenos.delete(nombre)
  colas.set(
    nombre,
    (colas.get(nombre) ?? []).filter((p) => !es(p)),
  )
  repartir(nombre)
}

/** De quién es la sesión que hay en las cookies, o `null`. */
function guardada(): string | null {
  const largo = new Int32Array(tarro, 0, 2)[1] ?? 0
  const texto = new TextDecoder().decode(new Uint8Array(tarro, 8).slice(0, largo))
  const cookies = JSON.parse(texto || '[]') as [string, string][]
  const trozos = cookies.filter(([k]) => k === CLAVE || k.startsWith(`${CLAVE}.`))
  if (trozos.length === 0) return null
  const valor = trozos.map(([, v]) => v).join('')
  return JSON.parse(stringFromBase64URL(valor.replace('base64-', ''))).user.id
}

async function abrirPestana() {
  const hielo = new Int32Array(new SharedArrayBuffer(4))
  const hilo = new Worker(new URL('./pestana.worker.mjs', import.meta.url), {
    workerData: { clave: CLAVE, tarro, hielo },
  })
  abiertas.push(hilo)
  const esperan = new Map<number, (m: { respuesta?: unknown; fallo?: string }) => void>()
  let ordenes = 0
  await new Promise<void>((lista, falla) => {
    hilo.on('error', falla)
    const avisos = new Map<number, Pide>()
    hilo.on('message', (m) => {
      if (m.lista) return lista()
      if (!m.pide) return esperan.get(m.id)?.(m)
      const { candado, nombre } = m
      if (m.pide === 'soltar') return soltar(nombre, (p) => p === avisos.get(candado))
      const pide: Pide = {
        nombre,
        candado,
        avisar: (toca) => hilo.postMessage({ candado, toca }),
      }
      avisos.set(candado, pide)
      tomar(pide, m)
    })
  })
  const pide = (orden: string, dato?: string) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ordenes++
      esperan.set(id, ({ respuesta, fallo }) =>
        fallo ? reject(new Error(fallo)) : resolve(respuesta),
      )
      hilo.postMessage({ id, orden, dato })
    })
  const congelada = async () => {
    while (Atomics.load(hielo, 0) !== 2) await new Promise((r) => setTimeout(r, 5))
  }
  return {
    pide,
    /** Se parará en su próxima escritura de la sesión: ya comparó, y todavía no escribió. */
    pararAlEscribir: () => {
      Atomics.store(hielo, 0, 1)
      return congelada
    },
    pararYa: () => {
      void pide('congelar')
      return congelada()
    },
    despertar: () => {
      Atomics.store(hielo, 0, 3)
      Atomics.notify(hielo, 0)
    },
  }
}
const unRato = (ms = 100) => new Promise((r) => setTimeout(r, ms))

beforeEach(() => {
  tarro = new SharedArrayBuffer(64 * 1024)
  abiertas = []
  duenos = new Map()
  colas = new Map()
})
afterEach(async () => {
  await Promise.all(abiertas.map((h) => h.terminate()))
})

type Pestana = Awaited<ReturnType<typeof abrirPestana>>
/** Con el turno ocupado, A se queda en la cola; se lo dan cuando ya no puede usarlo. */
async function congelarEnLaCola(a: Pestana, orden: string) {
  const ocupado: Pide = { nombre: TURNO, candado: 0, avisar: () => {} }
  tomar(ocupado)
  const deA = a.pide(orden, 'cajera-a')
  await unRato()
  await a.pararYa()
  soltar(TURNO, (p) => p === ocupado)
  return { termina: deA }
}

/** Lo que A tenía a medias, y quién estaba dentro antes. */
const OPERACIONES = [
  ['cierra sesión', 'cajera-a', 'salir'],
  ['renueva', 'cajera-a', 'renovar'],
  ['entra', null, 'entrar'],
] as const

it.each(OPERACIONES)(
  'A %s y la congelan entre comparar y escribir: al despertar no toca la sesión de B',
  {
    timeout: 40_000,
  },
  async (_c, dentro, orden) => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    if (dentro) expect(await a.pide('entrar', dentro)).toBeNull()
    const congelada = a.pararAlEscribir()
    const deA = a.pide(orden, 'cajera-a')
    await congelada()

    // O B espera a que A termine, o entra y se queda: nunca entra y después la pisan.
    const alPrimerIntento = await b.pide('entrar', 'cajera-b')
    if (alPrimerIntento !== null) expect(guardada()).toBe(dentro)
    a.despertar()
    await deA
    if (alPrimerIntento !== null) {
      expect(alPrimerIntento).toEqual({
        name: 'AuthRetryableFetchError',
        status: 503,
        texto: 'Cierra las otras pestañas de Tindivo e intenta de nuevo.',
      })
      expect(await b.pide('entrar', 'cajera-b')).toBeNull()
    }
    await unRato()
    expect(guardada()).toBe('cajera-b')
    for (const p of [a, b]) {
      expect(await p.pide('quien')).toBe('cajera-b')
      expect(await p.pide('ultimoAviso')).toBe('cajera-b')
    }
  },
)

it.each(OPERACIONES)(
  'A %s y la congelan antes de usar su turno: B entra igual, y A no toca nada al despertar',
  {
    timeout: 40_000,
  },
  async (_c, dentro, orden) => {
    const a = await abrirPestana()
    const b = await abrirPestana()
    if (dentro) expect(await a.pide('entrar', dentro)).toBeNull()
    const deA = await congelarEnLaCola(a, orden)

    const antes = Date.now()
    expect(await b.pide('entrar', 'cajera-b')).toBeNull()
    expect(Date.now() - antes).toBeLessThan(7_000)
    // Solo se espera una vez, aunque la congelada siga ahí.
    const segunda = Date.now()
    expect(await b.pide('entrar', 'cajera-b')).toBeNull()
    expect(Date.now() - segunda).toBeLessThan(1_000)

    // Más de lo que espera quien está despierto: cuenta como congelada.
    await unRato(1_500)
    a.despertar()
    const alDespertar = await deA.termina
    // Aquí sí entró otra: cerrar pestañas no lo arregla.
    if (orden === 'entrar') {
      expect(alDespertar).toMatchObject({
        status: 409,
        texto: 'Otra sesión entró en este navegador',
      })
    }
    await unRato()
    expect(guardada()).toBe('cajera-b')
    for (const p of [a, b]) {
      expect(await p.pide('quien')).toBe('cajera-b')
      expect(await p.pide('ultimoAviso')).toBe('cajera-b')
    }
  },
)

it('la congelan cerrando sesión, con el candado de auth-js: las demás pestañas no esperan para siempre', {
  timeout: 30_000,
}, async () => {
  const a = await abrirPestana()
  const b = await abrirPestana()
  expect(await a.pide('entrar', 'cajera-a')).toBeNull()
  const deA = await congelarEnLaCola(a, 'salir')

  expect(await b.pide('entrar', 'cajera-b')).toBeNull()
  expect(await b.pide('quien')).toBe('cajera-b')
  expect(await b.pide('salir', 'cajera-b')).toBe('ok')
  expect(guardada()).toBeNull()
  expect(await b.pide('entrar', 'cajera-b')).toBeNull()

  a.despertar()
  await deA.termina
  await unRato()
  expect(guardada()).toBe('cajera-b')
  expect(await a.pide('quien')).toBe('cajera-b')
  expect(await a.pide('ultimoAviso')).toBe('cajera-b')
})

it('la congelan a mitad de renovar: salir desde otra pestaña avisa del fallo, y al despertar ella se puede', {
  timeout: 40_000,
}, async () => {
  const a = await abrirPestana()
  const b = await abrirPestana()
  expect(await a.pide('entrar', 'cajera-a')).toBeNull()
  const congelada = a.pararAlEscribir()
  const deA = a.pide('renovar')
  await congelada()

  // Como cualquier cierre que no se pudo hacer: lo devuelve, no lo lanza.
  expect(await b.pide('salirDeAqui', 'cajera-a')).toBe(503)
  expect(await b.pide('salir', 'cajera-a')).toBe('error')
  expect(guardada()).toBe('cajera-a')

  a.despertar()
  await deA
  expect(await b.pide('salir', 'cajera-a')).toBe('ok')
  await unRato()
  expect(guardada()).toBeNull()
  expect(await a.pide('ultimoAviso')).toBeNull()
})

it('el servidor rechaza la renovación con otra congelada a medio escribir: nadie se queda esperando ni cree que salió', {
  timeout: 40_000,
}, async () => {
  const a = await abrirPestana()
  const b = await abrirPestana()
  expect(await a.pide('entrar', 'cajera-a')).toBeNull()
  const congelada = a.pararAlEscribir()
  const deA = a.pide('renovar')
  await congelada()

  await b.pide('rechazar')
  expect(await b.pide('renovarDos')).toEqual([400, 400])
  expect(guardada()).toBe('cajera-a')
  expect(await b.pide('ultimoAviso')).toBe('cajera-a')

  a.despertar()
  await deA
  expect(await a.pide('quien')).toBe('cajera-a')
})

it('la pestaña que tarda en salir está despierta: la otra la espera y no le quita el candado de auth-js', {
  timeout: 40_000,
}, async () => {
  const a = await abrirPestana()
  const b = await abrirPestana()
  await b.pide('sinPrisa')
  expect(await a.pide('entrar', 'cajera-a')).toBeNull()
  await a.pide('logoutTarda', '7000')
  const deA = a.pide('salirDeAqui', 'cajera-a')
  await unRato()
  expect(await b.pide('quien')).toBeNull()
  expect(await deA).toBeNull()
})

it('la que tarda en salir pierde el candado de auth-js: se le dice que no se pudo, no se lanza', {
  timeout: 40_000,
}, async () => {
  const a = await abrirPestana()
  const b = await abrirPestana()
  await a.pide('logoutTarda', '5000')
  expect(await a.pide('entrar', 'cajera-a')).toBeNull()
  const deA = a.pide('salirDeAqui', 'cajera-a')
  await unRato()
  expect(await b.pide('quien')).toBe('cajera-a')
  expect(await deA).toBe(409)

  // Lo suyo sigue en marcha: quien sabe releer la sesión dice lo que acabó pasando.
  while (guardada()) await unRato()
  expect(await a.pide('entrar', 'cajera-a')).toBeNull()
  const otraVez = a.pide('salir', 'cajera-a')
  await unRato()
  expect(await b.pide('quien')).toBe('cajera-a')
  expect(await otraVez).toBe('ok')
  expect(guardada()).toBeNull()
})
