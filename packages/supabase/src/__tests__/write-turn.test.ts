import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWriteTurn, WriteStuckError } from '../write-turn'

/**
 * CAX-B-007: los casos raros del turno de escribir, con el reloj simulado. Con hilos congelados de verdad y auth-js,
 * `pestana-congelada.test.ts`. Aquí una pestaña congelada es un candado que nadie suelta; si la pararon a mitad de
 * escribir, dejó además su marca.
 */
/** En Windows cada paso de `pasan` tarda unos 15 ms de verdad: 15 s simulados son casi 5 s. */
vi.setConfig({ testTimeout: 30_000 })

const TURNO = 'tindivo:k:write'
let tarro: Map<string, string>
let sueltan: (() => void)[]

const congelada = (nombre: string) =>
  new Promise<() => void>((tomado) => {
    void navigator.locks.request(
      nombre,
      () =>
        new Promise<void>((suelta) => {
          sueltan.push(suelta)
          tomado(suelta)
        }),
    )
  })
const reloj = globalThis.setTimeout
/** Deja pasar tiempo del reloj simulado, y a los candados, que son de verdad, contestar. */
async function pasan(ms: number) {
  for (let i = 0; i <= ms; i += 50) {
    await vi.advanceTimersByTimeAsync(i === 0 ? 0 : 50)
    await new Promise((r) => reloj(r, 0))
  }
}
function escribe(alone = createWriteTurn('k')) {
  const estado = { como: 'espera' as 'espera' | 'escribió' | Error, tarde: false }
  alone((tarde) => {
    estado.tarde = tarde
  }).then(
    () => {
      estado.como = 'escribió'
    },
    (e) => {
      estado.como = e
    },
  )
  return estado
}

beforeEach(() => {
  tarro = new Map()
  sueltan = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.stubGlobal('document', {
    get cookie() {
      return [...tarro].map(([k, v]) => `${k}=${v}`).join('; ')
    },
    set cookie(linea: string) {
      const [par = '', ...attrs] = linea.split(';')
      const i = par.indexOf('=')
      if (attrs.some((a) => /^\s*max-age=0$/i.test(a))) tarro.delete(par.slice(0, i))
      else tarro.set(par.slice(0, i), par.slice(i + 1))
    },
  })
})
afterEach(async () => {
  for (const suelta of sueltan) suelta()
  vi.useRealTimers()
  await new Promise((r) => setTimeout(r, 5))
  vi.unstubAllGlobals()
})

it('sin nadie más escribe enseguida y no deja nada en las cookies', async () => {
  const a = escribe()
  await pasan(0)
  expect(a).toEqual({ como: 'escribió', tarde: false })
  expect(tarro.size).toBe(0)
})

it('mientras escribe se ve su marca, y se quita aunque falle', async () => {
  let marca = ''
  const falla = createWriteTurn('k')(() => {
    marca = [...tarro.keys()].join()
    throw new Error('mía')
  }).catch((e) => e.message)
  await pasan(0)
  expect(await falla).toBe('mía')
  expect(marca).toBe('k-writing-0')
  expect(tarro.size).toBe(0)
})

it('congelada antes de escribir: se cambia de turno a los 5 s, y el siguiente ya no espera', async () => {
  await congelada(TURNO)
  const b = escribe()
  await pasan(4_900)
  expect(b.como).toBe('espera')
  await pasan(500)
  expect(b).toEqual({ como: 'escribió', tarde: false })
  expect([...tarro]).toEqual([['k-write-turn', '1']])
  const c = escribe()
  await pasan(0)
  expect(c.como).toBe('escribió')
})

it('otra congelada en el turno siguiente: se pasa al que sigue', async () => {
  await congelada(TURNO)
  await congelada(`${TURNO}:1`)
  const b = escribe()
  await pasan(10_500)
  expect(b).toEqual({ como: 'escribió', tarde: false })
  expect(tarro.get('k-write-turn')).toBe('2')
})

it('mientras esperaba para cambiar el turno, otras ya fueron más allá: no lo devuelve atrás', async () => {
  await congelada(TURNO)
  const suelta = await congelada(`${TURNO}:1`)
  const b = escribe()
  await pasan(5_500)
  tarro.set('k-write-turn', '2')
  suelta()
  await pasan(50)
  expect(tarro.get('k-write-turn')).toBe('2')
  expect(b.como).toBe('escribió')
})

it('tres turnos seguidos congelados: no espera para siempre ni escribe', async () => {
  await congelada(TURNO)
  await congelada(`${TURNO}:1`)
  await congelada(`${TURNO}:2`)
  const b = escribe()
  await pasan(15_500)
  expect(b.como).toBeInstanceOf(WriteStuckError)
  expect(tarro.size).toBe(0)
})

it('congelada a mitad de escribir: no se escribe ni se cambia de turno; al despertar ella, sí', async () => {
  const suelta = await congelada(TURNO)
  tarro.set('k-writing-0', '1')
  const b = escribe()
  await pasan(5_500)
  expect(b.como).toBeInstanceOf(WriteStuckError)
  expect([...tarro.keys()]).toEqual(['k-writing-0'])

  tarro.delete('k-writing-0')
  suelta()
  await pasan(0)
  const otra = escribe()
  await pasan(0)
  expect(otra.como).toBe('escribió')
})

it('empezó a escribir justo cuando se cambiaba el turno: se vuelve atrás y se la espera', async () => {
  const suelta = await congelada(TURNO)
  const b = escribe()
  await pasan(5_000)
  expect(tarro.get('k-write-turn')).toBe('1')
  // Había comprobado su turno antes de verse el cambio.
  tarro.set('k-writing-0', '1')
  await pasan(150)
  expect(b.como).toBe('espera')
  expect(tarro.get('k-write-turn')).toBe('0')
  tarro.delete('k-writing-0')
  suelta()
  await pasan(200)
  expect(b.como).toBe('escribió')
})

it('una marca de otro turno, que todavía escribe: nadie más escribe', async () => {
  const suelta = await congelada(TURNO)
  tarro.set('k-write-turn', '1')
  tarro.set('k-writing-0', '1')
  const b = escribe()
  await pasan(300)
  expect(b.como).toBe('espera')
  expect(tarro.get('k-writing-0')).toBe('1')
  tarro.delete('k-writing-0')
  suelta()
  await pasan(200)
  expect(b.como).toBe('escribió')
})

it('la marca de una pestaña que murió escribiendo no estorba: la quita el siguiente', async () => {
  tarro.set('k-writing-0', '1')
  const b = escribe()
  await pasan(0)
  expect(b.como).toBe('escribió')
  expect(tarro.size).toBe(0)
})

it('murió al despertar, con el turno ya cambiado: su marca no tiene dueño y se quita', async () => {
  tarro.set('k-write-turn', '1')
  tarro.set('k-writing-0', '1')
  const b = escribe()
  await pasan(400)
  expect(b.como).toBe('escribió')
  expect([...tarro]).toEqual([['k-write-turn', '1']])
})

it('una marca sin dueño y otra pestaña congelada en la cola: se cambia de turno igual', async () => {
  await congelada(`${TURNO}:1`)
  tarro.set('k-write-turn', '1')
  tarro.set('k-writing-0', '1')
  const b = escribe()
  await pasan(5_700)
  expect(b.como).toBe('escribió')
  expect([...tarro]).toEqual([['k-write-turn', '2']])
})

it('al quitar una marca sin dueño retiene ese turno hasta que se vea: nadie lo toma y se queda sin la suya', async () => {
  tarro.set('k-write-turn', '1')
  tarro.set('k-writing-0', '1')
  escribe()
  await pasan(100)
  expect(tarro.has('k-writing-0')).toBe(false)
  const libre = () =>
    navigator.locks.request(TURNO, { ifAvailable: true }, async (candado) => candado !== null)
  expect(await libre()).toBe(false)
  await pasan(150)
  expect(await libre()).toBe(true)
})

it('la congelan mientras cambia el turno y otras van más allá: al despertar no lo devuelve atrás', async () => {
  await congelada(TURNO)
  const b = escribe()
  await pasan(5_000)
  expect(tarro.get('k-write-turn')).toBe('1')
  await congelada(`${TURNO}:2`)
  tarro.set('k-write-turn', '2')
  tarro.set('k-writing-2', '1')
  await pasan(150)
  expect(tarro.get('k-write-turn')).toBe('2')
  expect(b.como).toBe('espera')
})

it.each([
  ['esperó despierta', 3_000, false],
  ['la congelaron en la cola', 60_000, true],
])('le dan su turno, que no cambió, y %s', async (_c, ms, tarde) => {
  const suelta = await congelada(TURNO)
  const a = escribe()
  await pasan(0)
  // Pasa el tiempo y ningún reloj suyo corre: es lo que ve una pestaña congelada.
  vi.setSystemTime(Date.now() + ms)
  suelta()
  await pasan(50)
  expect(a).toEqual({ como: 'escribió', tarde })
  expect(tarro.size).toBe(0)
})

it('le dan el turno cuando ya cambió: vuelve a la cola y se le dice que llega tarde', async () => {
  const suelta = await congelada(TURNO)
  const a = escribe()
  await pasan(50)
  tarro.set('k-write-turn', '1')
  suelta()
  await pasan(50)
  expect(a).toEqual({ como: 'escribió', tarde: true })
})

it('una pestaña de la versión anterior le quita el turno mientras espera: lo vuelve a pedir', async () => {
  const real = navigator.locks
  let veces = 0
  const request = (...args: Parameters<LockManager['request']>) =>
    veces++ === 0 ? Promise.reject(new DOMException('robado', 'AbortError')) : real.request(...args)
  vi.stubGlobal('navigator', { locks: { request } })
  const a = escribe()
  await pasan(0)
  expect(veces).toBe(2)
  expect(a).toEqual({ como: 'escribió', tarde: true })
})

it.each([
  ['no hay Web Locks', {}],
  [
    'el navegador no los deja usar',
    { locks: { request: () => Promise.reject(new DOMException('no', 'SecurityError')) } },
  ],
])('%s: se escribe igual', async (_c, navegador) => {
  vi.stubGlobal('navigator', navegador)
  const a = escribe()
  await pasan(0)
  expect(a.como).toBe('escribió')
})
