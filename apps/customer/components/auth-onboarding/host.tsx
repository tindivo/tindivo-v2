'use client'

import { savedAccount, shouldClearStaleSession, signOutLocal } from '@tindivo/supabase'
import { useEffect } from 'react'
import { clearOnboardingResume, readOnboardingResume, useOnboarding } from '@/lib/onboarding-store'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { AuthOnboardingSheet } from './auth-onboarding-sheet'
import { getProfileStatus } from './persistence'

/**
 * Si hay un resume pendiente (post-redirect de Google) y la sesión existe,
 * reabre el sheet en el paso que falte. Devuelve true si lo abrió.
 */
export async function resumeOnboardingIfPending(): Promise<boolean> {
  const resume = readOnboardingResume()
  if (!resume) return false
  // getUser() valida contra el servidor: una sesión obsoleta de un usuario borrado
  // no debe reabrir el onboarding (escribiría con un user_id inexistente → FK).
  const supabase = getSupabaseBrowser()
  // De quién es la sesión que se pregunta: mientras responde puede entrar otra cuenta, y esa no se limpia.
  const cuenta = savedAccount(supabase)
  const { data, error } = await supabase.auth.getUser()
  const user = data.user
  if (!user) {
    // `user: null` NO significa «sesión mala»: también sale así cuando no se
    // pudo preguntar. Solo se limpia cuando el servidor de auth respondió y
    // desmintió la sesión; si simplemente no hubo red, se deja como está y ya
    // se reintentará. Ver `sessionVerdict`.
    //
    // Local y no global: es una limpieza de esta pestaña, no un logout. Con
    // scope global, un resume caducado aquí cerraría la sesión del cliente en
    // sus otros dispositivos.
    if (cuenta && shouldClearStaleSession({ data, error })) {
      await signOutLocal(supabase, cuenta).catch(() => {})
    }
    return false
  }

  const status = await getProfileStatus(user.id)
  const meta = user.user_metadata as { full_name?: string; name?: string } | undefined
  const fullName = status.fullName ?? meta?.full_name ?? meta?.name ?? null
  const common = {
    path: 'google' as const,
    variant: 'google-resume' as const,
    next: resume.next,
    fullName,
    email: user.email ?? null,
  }

  if (!status.hasProfile) {
    useOnboarding.getState().openSheet({ ...common, step: 'google-name' })
  } else if (!status.hasPhone) {
    useOnboarding.getState().openSheet({ ...common, step: 'phone' })
  } else if (!status.hasAddress) {
    useOnboarding.getState().openSheet({ ...common, step: 'address' })
  } else {
    clearOnboardingResume()
    return false
  }
  return true
}

/**
 * Isla cliente montada en el layout: renderiza el sheet global y, en cargas
 * completas de página, reanuda el onboarding tras el redirect de Google.
 * (La navegación client-side desde /auth/callback llama resumeOnboardingIfPending
 * directamente porque el layout no se re-monta.)
 */
export function AuthOnboardingHost() {
  useEffect(() => {
    void resumeOnboardingIfPending()
  }, [])

  return <AuthOnboardingSheet />
}
