import type { TypedSupabaseClient } from '@tindivo/supabase'

/**
 * El UUID del pedido con ese `short_id` si es de esta cuenta; si no, `undefined`. Se lee con el servicio y se filtra
 * por el dueño aunque la 0304 solo señale pedidos propios: un pedido ajeno nunca sale. Es un dato de ayuda para que la
 * app abra el pedido que bloquea: si la lectura falla, el 409 sale igual, sin él.
 */
export async function findOwnOrderId(
  db: TypedSupabaseClient,
  shortId: string,
  customerUserId: string,
): Promise<string | undefined> {
  const { data } = await db
    .from('orders')
    .select('id')
    .eq('short_id', shortId)
    .eq('customer_user_id', customerUserId)
    .maybeSingle()
  return data?.id
}
