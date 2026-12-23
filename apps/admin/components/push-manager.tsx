'use client'

import { subscribeToPush } from '@tindivo/ui'
import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { getSupabaseBrowser } from '@/lib/supabase/client'

const VAPID = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? ''

/**
 * Registra el service worker (instalabilidad) y gestiona la suscripción push.
 * Se auto-suscribe si el permiso ya está concedido; si está "default" y hay sesión,
 * muestra un botón flotante para activarlo (el prompt va dentro del gesto del usuario).
 *
 * Se repite al entrar otra cuenta: el navegador tiene una sola suscripción, y sin esto seguiría recibiendo los avisos de
 * la anterior hasta recargar. Un refresco de token no cambia la cuenta y no repite nada.
 */
export function PushManager() {
  const [show, setShow] = useState(false)

  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    }
    let cuenta: string | null = null
    const { data } = getSupabaseBrowser().auth.onAuthStateChange((_e, session) => {
      const ahora = session?.user.id ?? null
      if (ahora === cuenta) return
      cuenta = ahora
      if (!ahora || !VAPID || typeof Notification === 'undefined') {
        setShow(false)
        return
      }
      if (Notification.permission === 'granted') {
        // Fuera del callback: la petición lee la sesión y supabase-js aún tiene su candado.
        setTimeout(() => {
          subscribeToPush(VAPID, (s) => api.post('/push/subscriptions', s)).catch(() => {})
        }, 0)
      } else if (Notification.permission === 'default') {
        setShow(true)
      }
    })
    return () => data.subscription.unsubscribe()
  }, [])

  if (!show) return null
  return (
    <button
      type="button"
      onClick={async () => {
        const r = await subscribeToPush(VAPID, (s) => api.post('/push/subscriptions', s)).catch(
          () => 'denied' as const,
        )
        if (r !== 'unsupported') setShow(false)
      }}
      className="fixed right-3 bottom-3 z-50 rounded-full bg-ink px-4 py-2 font-semibold text-[13px] text-white shadow-lg"
    >
      🔔 Activar avisos
    </button>
  )
}
