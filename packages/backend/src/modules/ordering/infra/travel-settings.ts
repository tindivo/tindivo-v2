import type { TypedSupabaseClient } from '@tindivo/supabase'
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

/** Lee el trayecto de `app_settings`; un fallo de lectura deja el rango en `null`, no rompe el pedido. */
export async function readTravelMinutes(
  db: TypedSupabaseClient,
): Promise<{ min: number; max: number } | null> {
  return travelMinutesFrom(await readTimers(db))
}
