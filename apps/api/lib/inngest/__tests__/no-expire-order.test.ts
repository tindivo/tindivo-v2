/**
 * Guarda (decisión de Fable, 2026-12-20): las cancelaciones por tiempo las ejecuta solo
 * `cancel_expired_prepay_orders` (el pg_cron y el despertador de Inngest vía `runExpirySweep`). Nadie vuelve a
 * invocar la RPC `expire_order`, que cancela sin mirar el reloj ni la configuración vigente.
 *
 * Busca el LITERAL `expire_order` sin `_` detrás, no una forma concreta de llamada: así no se escapa con
 * `rpc<'x'>('…')`, con un espacio antes del paréntesis, con una variable, con una plantilla ni con un `fetch` a
 * `/rpc/…`. Recorre `apps`, `packages`, `supabase/functions` y `scripts`, en todas las extensiones de JS y TS.
 * Fuera de la búsqueda quedan solo:
 *   - `database.types.ts` (generado desde la base, donde la función todavía existe);
 *   - este archivo;
 *   - las líneas que son solo comentario (empiezan por `//`, `/*` o `*`): citan la ruta antigua, no la llaman;
 *   - `ALLOWED`: líneas exactas que nombran la función sin invocarla, cada una con su porqué.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SELF = fileURLToPath(import.meta.url)
const ROOT = join(dirname(SELF), '../../../../..')
const DIRS = ['apps', 'packages', 'supabase/functions', 'scripts']
const SKIP = new Set([
  'node_modules',
  '.next',
  '.turbo',
  'build',
  'dist',
  'coverage',
  '.gradle',
  '.vercel',
])
const EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
const NEEDLE = /expire_order(?!_)/

/** Ruta (relativa a la raíz, con `/`) → líneas exactas (sin sangría) que pueden nombrar la función. */
const ALLOWED: Record<string, readonly string[]> = {
  // Inventario de las funciones de la base que emiten eventos con datos del cliente (borrado de cuenta): la función
  // sigue existiendo en la base y emite `OrderExpired`, así que el inventario la nombra. No la invoca.
  'apps/api/lib/__tests__/account-deletion-coverage.integration.test.ts': [
    "'expire_order|order|OrderExpired': PA(),",
  ],
}

const isCommentOnly = (line: string) => /^(\/\/|\/\*|\*)/.test(line)

/** Números de línea (desde 1) que nombran la función fuera de un comentario y de `ALLOWED`. */
function offendingLines(text: string, allowed: readonly string[] = []): number[] {
  return text.split(/\r?\n/).flatMap((raw, i) => {
    // Un `/* … */` cerrado en la misma línea no esconde el código que le sigue.
    const line = raw
      .trim()
      .replace(/\/\*.*?\*\//g, '')
      .trim()
    if (!NEEDLE.test(line) || isCommentOnly(line) || allowed.includes(line)) return []
    return [i + 1]
  })
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return []
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sources(full)
    if (!EXT.test(name) || name === 'database.types.ts' || full === SELF) return []
    return [full]
  })
}

describe('nadie invoca la RPC expire_order', () => {
  it.each([
    ['genérico de tipo', "await db.rpc<'x'>('expire_order', { p_order_id: id })"],
    ['espacio antes del paréntesis', "await db.rpc ('expire_order', { p_order_id: id })"],
    ['comillas dobles', 'await db.rpc("expire_order")'],
    ['variable', "const fn = 'expire_order'"],
    ['plantilla', 'await db.rpc(`expire_order`)'],
    ['fetch a PostgREST', 'await fetch(base + "/rest/v1/rpc/expire_order", { method: "POST" })'],
    ['código con comentario al final', "db.rpc(name) // name = 'expire_order'"],
    ['código tras un comentario de bloque', "/* x */ await db.rpc('expire_order')"],
  ])('detecta la forma «%s»', (_forma, line) => {
    expect(offendingLines(`const a = 1\n${line}\n`)).toEqual([2])
  })

  it.each([
    ['comentario de línea', '// la ruta `expire_order` de Inngest ya no existe'],
    ['línea de un bloque', ' * Antes, `expire_order` con `prepay_timeout` no hacía nada.'],
    ['apertura de bloque', '/* expire_order */'],
    ['otra función con el prefijo', "await db.rpc('expire_order_v2_internal')"],
    ['línea permitida', "'expire_order|order|OrderExpired': PA(),"],
  ])('no marca: %s', (_caso, line) => {
    expect(offendingLines(line, ["'expire_order|order|OrderExpired': PA(),"])).toEqual([])
  })

  it(`cero menciones fuera de comentarios en ${DIRS.join(', ')}`, () => {
    const files = DIRS.flatMap((d) => sources(join(ROOT, d)))
    expect(files.length).toBeGreaterThan(100)
    const hits = files.flatMap((f) => {
      const rel = relative(ROOT, f).split('\\').join('/')
      return offendingLines(readFileSync(f, 'utf8'), ALLOWED[rel] ?? []).map((n) => `${rel}:${n}`)
    })
    expect(hits).toEqual([])
  })

  it('la lista de permitidas no se queda vieja: cada línea sigue en su archivo', () => {
    for (const [rel, lines] of Object.entries(ALLOWED)) {
      const text = readFileSync(join(ROOT, rel), 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
      for (const line of lines) expect(text).toContain(line)
    }
  })
})
