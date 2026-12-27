/**
 * Una segunda sesión `psql` que retiene lo que toque dentro de una transacción con `pg_sleep`.
 *
 * Sirve para provocar un intercalado REAL entre dos transacciones: la sesión corre `sql`, se queda
 * dormida con sus bloqueos tomados y confirma al despertar. Quien llama espera a verla en `PgSleep`
 * antes de lanzar la segunda operación, así que el orden no depende de la suerte.
 *
 * Extraída sin cambios de `deliver-payment-guard.integration.test.ts` (mismo patrón que
 * `conFilaRetenida` de delivery-payment-proof) para reusarla en `balance-recalc-concurrency`.
 */
import { execFileSync, spawn } from 'node:child_process'
import { setTimeout as espera } from 'node:timers/promises'
import { expect } from 'vitest'

export const DB_CONTAINER = 'supabase_db_zpnipajgwfthxhdtzhly'

/**
 * Abre otra sesión `psql` que corre `sql` dentro de una transacción con `pg_sleep` (así lo que toque
 * queda retenido), espera a que esté dormida y devuelve la promesa de su cierre. `id` solo distingue
 * la sesión en `pg_stat_activity`; `fin` dice si al despertar confirma o deshace.
 */
export async function sesionRetenida(
  id: string,
  sql: string,
  fin: 'COMMIT' | 'ROLLBACK' = 'COMMIT',
) {
  const app = `guardia-${id}`
  const proc = spawn(
    'docker',
    [
      'exec',
      '-i',
      DB_CONTAINER,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  )
  let stderr = ''
  proc.stderr.on('data', (d) => {
    stderr += String(d)
  })
  const terminado = new Promise<void>((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`la sesión retenida terminó con ${code}: ${stderr}`)),
    )
  })
  proc.stdin.end(`SET application_name = '${app}'; BEGIN; ${sql} SELECT pg_sleep(2); ${fin};\n`)

  let reteniendo = false
  for (let i = 0; i < 200 && !reteniendo; i++) {
    const n = execFileSync(
      'docker',
      [
        'exec',
        DB_CONTAINER,
        'psql',
        '-U',
        'postgres',
        '-tAc',
        `select count(*) from pg_stat_activity where application_name = '${app}' and wait_event = 'PgSleep'`,
      ],
      { encoding: 'utf8' },
    ).trim()
    reteniendo = n === '1'
    if (!reteniendo) await espera(50)
  }
  expect(reteniendo, 'la sesión nunca llegó a retener la fila').toBe(true)
  return { terminado }
}

/**
 * Corre `sql` en una sesión `psql` de `postgres`, en UTF-8 y con ON_ERROR_STOP, y devuelve el código, las líneas de
 * salida, stderr y lo que tardó. No abre transacción: quien llama pone su `BEGIN` y su final.
 */
export function psql(
  sql: string,
  usuario = 'postgres',
): Promise<{ code: number | null; lineas: string[]; stderr: string; ms: number }> {
  return new Promise((resolve, reject) => {
    const inicio = Date.now()
    const proc = spawn(
      'docker',
      [
        ...['exec', '-i', DB_CONTAINER, 'psql', '-U', usuario, '-d', 'postgres'],
        ...['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'],
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    let out = ''
    let stderr = ''
    proc.stdout.on('data', (d) => {
      out += String(d)
    })
    proc.stderr.on('data', (d) => {
      stderr += String(d)
    })
    proc.on('error', reject)
    proc.on('close', (code) =>
      resolve({
        code,
        lineas: out.split(/\r?\n/).filter(Boolean),
        stderr,
        ms: Date.now() - inicio,
      }),
    )
    proc.stdin.end(Buffer.from(`SET client_encoding = 'UTF8';\n${sql}\n`, 'utf8'))
  })
}
