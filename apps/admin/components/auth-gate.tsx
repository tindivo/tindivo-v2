'use client'

import { LoadingState } from '@tindivo/ui'
import { Fragment, type ReactNode, useEffect, useState } from 'react'
import { bindSessionOwner } from '@/lib/session-scope'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { Login } from './login'

/**
 * Puerta de autenticación: muestra Login o el shell según la sesión (reactivo a signIn/signOut).
 *
 * La cuenta es la `key` de todo el panel: si pasa de A a B sin quedar sin sesión (otra pestaña), cada pantalla se monta
 * de nuevo. B no hereda los nombres, teléfonos ni importes que leyó A, y lo que A dejó pedido responde a una pantalla
 * que ya no existe (CAX-D-007). Un refresco de token no cambia la cuenta y no remonta.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  /** `undefined`: todavía no se sabe. `null`: sin sesión. */
  const [account, setAccount] = useState<string | null>()

  useEffect(() => {
    const sb = getSupabaseBrowser()
    let isKnown = false
    const enter = (userId: string | null) => {
      isKnown = true
      bindSessionOwner(userId)
      setAccount(userId)
    }
    // Se resuelve pase lo que pase: si el refresh token guardado ya no vale, `getSession()` REVIENTA en vez de resolver
    // con sesión nula, y la pantalla se quedaba en «Verificando acceso…» para siempre. Un fallo al recuperar la sesión
    // ES no tener sesión. Si un evento llegó antes, es más reciente que esta lectura y manda.
    sb.auth
      .getSession()
      .then(
        ({ data }) => data.session?.user.id ?? null,
        () => null,
      )
      .then((userId) => {
        if (!isKnown) enter(userId)
      })
    const { data: sub } = sb.auth.onAuthStateChange((_e, s) => enter(s?.user.id ?? null))
    return () => sub.subscription.unsubscribe()
  }, [])

  if (account === undefined)
    return (
      <LoadingState
        variant="fullscreen"
        label="Verificando acceso…"
        description="Tindivo Administrador"
        icon="shield_lock"
      />
    )
  if (account === null) return <Login />
  return <Fragment key={account}>{children}</Fragment>
}
