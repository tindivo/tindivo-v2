import { apiFor } from '@/lib/api'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * Cambia el nombre de `owner`, y solo el suyo.
 *
 * El nombre vive también en la sesión, de donde sale el saludo del inicio. `auth.updateUser` lo firmaría con la que haya
 * cuando le toque su turno, que puede ser de otra cuenta: por eso se envía con el token de `owner` ya leído, y después
 * se renueva la sesión, que solo trae lo de quien esté dentro.
 */
export async function saveOwnName(owner: string, fullName: string): Promise<void> {
  await apiFor(owner).put('/customer/profile', { fullName })

  const { auth } = getSupabaseBrowser()
  const { data } = await auth.getSession()
  if (data.session?.user.id !== owner) return
  try {
    await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '',
        authorization: `Bearer ${data.session.access_token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ data: { full_name: fullName } }),
    })
    await auth.refreshSession()
  } catch {
    // El nombre ya quedó en el perfil; el saludo se pone al día con la siguiente renovación.
  }
}
