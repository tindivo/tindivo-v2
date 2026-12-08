import type { TypedSupabaseClient } from '@tindivo/supabase'
import { travelMinutesFrom } from '../domain/travel-minutes'

/**
 * `app_settings.timers` tal cual; un fallo de lectura lo deja en `null`, no rompe el pedido.
 * Quien lo usa valida lo suyo (`travelMinutesFrom`, `currentWaitOf`): aquí no se inventa nada.
 */
export async function readTimers(db: TypedSupabaseClient): Promise<unknown> {
  const { data } = await db.from('app_settings').select('value').eq('key', 'timers').maybeSingle()
  return data?.value ?? null
}

/** Lee el trayecto de `app_settings`; un fallo de lectura deja el rango en `null`, no rompe el pedido. */
export async function readTravelMinutes(
  db: TypedSupabaseClient,
): Promise<{ min: number; max: number } | null> {
  return travelMinutesFrom(await readTimers(db))
}
