/**
 * Cuánto duerme el despertador de Inngest antes de llamar al barrido `cancel_expired_prepay_orders` (decisión de
 * Fable, 2026-12-20, cambio B). Lee los plazos igual que `currentWait`: así despierta cuando el cron ya puede
 * cancelar, y no inventa un plazo propio.
 */

import type { WaitKind } from '@tindivo/contracts'
import { type WaitTimerTexts, waitMinutesOf } from './current-wait'

/**
 * `settings`: lo que devuelve `readTimerSettings`. `undefined` (la lectura falló) lanza, para que Inngest reintente
 * el paso. `null` (sin fila) usa los respaldos del cron. Devuelve `null` si el cron abortaría por una clave que
 * `::int` no lee: no hay nada que esperar. Un plazo de 0 o negativo duerme 0.
 */
export function wakeDelayMs(
  settings: { waitTexts: WaitTimerTexts } | null | undefined,
  kind: WaitKind,
): number | null {
  if (settings === undefined) throw new Error('No se pudo leer app_settings.timers')
  const minutes = waitMinutesOf(settings?.waitTexts ?? null)
  if (minutes === null) return null
  return Math.max(0, minutes[kind] * 60_000)
}
