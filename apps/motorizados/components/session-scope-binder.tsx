'use client'

import { useEffect } from 'react'
import { bindSessionOwner } from '@/lib/session-scope'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * Le dice a `session-scope` de quién es la sesión vigente. Va en el layout raíz, y no en el de `(driver)`, porque
 * la ficha del pedido (`/pedido`, `/entrega`) vive fuera de ese grupo y también guarda estado de la sesión.
 *
 * Un fallo al recuperar la sesión ES no tener sesión, como en `(driver)/layout.tsx`.
 */
export function SessionScopeBinder() {
  useEffect(() => {
    const sb = getSupabaseBrowser()
    sb.auth
      .getSession()
      .then(({ data }) => bindSessionOwner(data.session?.user.id ?? null))
      .catch(() => bindSessionOwner(null))
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) =>
      bindSessionOwner(session?.user.id ?? null),
    )
    return () => sub.subscription.unsubscribe()
  }, [])
  return null
}
