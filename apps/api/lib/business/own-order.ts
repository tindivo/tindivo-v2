import { DomainError } from '@tindivo/core'
import type { createServiceClient } from '@/lib/supabase/service'

/**
 * CAX-003: el pedido de otro negocio responde igual que uno inexistente (404, con el mismo texto de las funciones de la
 * base, que sí los distinguen). Se llama antes de la RPC; para el dueño no cambia nada.
 */
export async function assertOwnBusinessOrder(
  service: ReturnType<typeof createServiceClient>,
  orderId: string,
  userId: string,
): Promise<void> {
  const { data, error } = await service
    .from('orders')
    .select('id,businesses!inner(user_id)')
    .eq('id', orderId)
    .eq('businesses.user_id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new DomainError('Pedido no existe', 'not_found')
}
