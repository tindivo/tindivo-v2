import type { TypedSupabaseClient } from '@tindivo/supabase'
import { WAIT_TIMER_KEYS, type WaitTimerTexts } from '../domain/current-wait'
import { travelMinutesFrom } from '../domain/travel-minutes'

/**
 * `app_settings.timers` tal cual: `null` si no hay fila (los respaldos del cron valen) y `undefined` si la lectura
 * falló (no se sabe qué plazo aplica la base). No rompe el pedido; quien lo usa valida lo suyo.
 */
export async function readTimers(db: TypedSupabaseClient): Promise<unknown> {
  const { data, error } = await db
    .from('app_settings')
    .select('value')
    .eq('key', 'timers')
    .maybeSingle()
  if (error) return undefined
  return data?.value ?? null
}

/**
 * Las cuatro claves como las lee el cron: `value->>clave`, el texto exacto de jsonb (un `8.0` sigue siendo `'8.0'`).
 * `JSON.parse` del valor entero no sirve: lo deja en `8` y esconde que `::int` lo rechaza.
 */
export const WAIT_TIMER_TEXT_COLUMNS =
  'acceptanceMinutes:value->>acceptanceMinutes,paymentMinutes:value->>paymentMinutes,validationMinutes:value->>validationMinutes,prepayVerificationMinutes:value->>prepayVerificationMinutes'

/** De una fila leída con `WAIT_TIMER_TEXT_COLUMNS`, los cuatro textos (`null` si la clave falta o no es texto). */
export function waitTimerTextsOf(row: unknown): WaitTimerTexts {
  const r = (typeof row === 'object' && row !== null ? row : {}) as Record<string, unknown>
  const out = {} as WaitTimerTexts
  for (const key of WAIT_TIMER_KEYS) {
    const v = r[key]
    out[key] = typeof v === 'string' ? v : null
  }
  return out
}

export interface TimerSettings {
  /** `app_settings.timers` parseado: para lo que no decide un plazo del cron (el trayecto). */
  value: unknown
  /** Los textos de `->>` para `currentWaitOf` y `prepayTimersFrom`. */
  waitTexts: WaitTimerTexts
}

/** Como `readTimers` (`null` sin fila, `undefined` si falló), con los cuatro plazos como texto de `->>`. */
export async function readTimerSettings(
  db: TypedSupabaseClient,
): Promise<TimerSettings | null | undefined> {
  const { data, error } = await db
    .from('app_settings')
    .select(`value,${WAIT_TIMER_TEXT_COLUMNS}`)
    .eq('key', 'timers')
    .maybeSingle()
  if (error) return undefined
  if (!data) return null
  return { value: (data as { value?: unknown }).value ?? null, waitTexts: waitTimerTextsOf(data) }
}

/** Lee el trayecto de `app_settings`; un fallo de lectura deja el rango en `null`, no rompe el pedido. */
export async function readTravelMinutes(
  db: TypedSupabaseClient,
): Promise<{ min: number; max: number } | null> {
  return travelMinutesFrom(await readTimers(db))
}
