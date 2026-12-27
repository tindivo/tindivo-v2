import type { PromoReason, PromoState } from '@/features/checkout/types'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/** La promo de lanzamiento de la cuenta que está dentro (0187), solo para pintarla. `null`: no se pudo leer. */
export async function fetchLaunchPromo(): Promise<PromoState | null> {
  const { data, error } = await getSupabaseBrowser().rpc('current_customer_promo_free_delivery')
  if (error) console.error('[checkout] promo de envío:', error.message)
  if (error || !data || typeof data !== 'object') return null
  const promo = data as { eligible?: boolean; reason?: string }
  return {
    eligible: promo.eligible === true,
    reason: (promo.reason ?? 'inactive') as PromoReason,
  }
}
