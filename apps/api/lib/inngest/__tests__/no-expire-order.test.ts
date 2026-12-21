/**
 * Guarda (decisión de Fable, 2026-12-20): las cancelaciones por tiempo las ejecuta solo
 * `cancel_expired_prepay_orders` (el pg_cron y el despertador de Inngest vía `runExpirySweep`). Nadie en `apps/` ni en
 * `packages/` vuelve a llamar a la RPC `expire_order`, que cancela sin mirar el reloj ni la configuración vigente.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../..')
const SKIP = new Set(['node_modules', '.next', '.turbo', 'build', 'dist', 'coverage', '.gradle'])
// Partido en dos para que este archivo no se encuentre a sí mismo.
const NEEDLE = new RegExp(`rpc\\(\\s*['"\`]${'expire'}_order['"\`]`)

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP.has(name)) return []
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sources(full)
    return /\.(ts|tsx|mts|js|mjs)$/.test(name) ? [full] : []
  })
}

describe('nadie llama a la RPC expire_order', () => {
  it('cero llamadas en apps/ y packages/', () => {
    const hits = ['apps', 'packages']
      .flatMap((d) => sources(join(ROOT, d)))
      .filter((f) => NEEDLE.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f))
    expect(hits).toEqual([])
  })
})
