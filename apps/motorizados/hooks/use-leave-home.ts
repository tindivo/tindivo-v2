'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef } from 'react'
import { goHome } from '@/lib/go-home'

/** El toque de «Volver al inicio» o de la flecha de una ficha: sale sin acabar en la página de error (`goHome`). */
export function useLeaveHome(
  orderId: string,
  { previous = false }: { previous?: boolean } = {},
): () => void {
  const router = useRouter()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useCallback(
    () => void goHome(router, orderId, () => mounted.current, { tapped: true, previous }),
    [router, orderId, previous],
  )
}

const RETRY_MS = 5000

/**
 * Sale solo al inicio mientras `active`: ahora si se puede y, si no hay señal, en cuanto la haya. `mayLeave` se mira
 * justo antes de moverse.
 */
export function useAutoHome(orderId: string, active: boolean, mayLeave?: () => boolean): void {
  const router = useRouter()
  const allowed = useRef(mayLeave)
  allowed.current = mayLeave
  useEffect(() => {
    if (!active) return
    let current = true
    const retry = () => void goHome(router, orderId, () => current && (allowed.current?.() ?? true))
    retry()
    window.addEventListener('online', retry)
    const timer = window.setInterval(retry, RETRY_MS)
    return () => {
      current = false
      window.removeEventListener('online', retry)
      window.clearInterval(timer)
    }
  }, [active, router, orderId])
}
