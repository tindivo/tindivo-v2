import type { TypedSupabaseClient } from '@tindivo/supabase'

/**
 * El barrido de las cancelaciones por tiempo: `cancel_expired_prepay_orders()` (0287), la misma función que corre el
 * pg_cron cada minuto. Inngest la llama en el paso final de sus despertadores en vez de cancelar por su cuenta: un
 * solo escritor, con los mismos plazos, motivos, notas y eventos (decisión de Fable, 2026-12-20, cambio A). Si la
 * RPC falla (p. ej. una clave de `timers` que `::int` no lee), lanza para que Inngest reintente.
 */
export async function runExpirySweep(svc: TypedSupabaseClient): Promise<{ cancelled: number }> {
  const { data, error } = await svc.rpc('cancel_expired_prepay_orders')
  if (error) throw new Error(error.message)
  return { cancelled: data }
}
