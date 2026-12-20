import { DomainError } from '@tindivo/core'
import { createServiceClient } from '@/lib/supabase/service'

/** El negocio del usuario autenticado: nadie opera ni consulta el local de otro. */
export async function requireOwnBusiness(userId: string) {
  const service = createServiceClient()
  const { data, error } = await service
    .from('businesses')
    .select('id, name, default_payment_qr_slot')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) throw new DomainError('Negocio no encontrado', 'not_found')
  return { service, biz: data }
}
