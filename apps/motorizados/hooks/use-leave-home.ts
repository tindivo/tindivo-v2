'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef } from 'react'
import { goHome } from '@/lib/go-home'

/** El toque de «Volver al inicio» o de la flecha de una ficha: sale sin acabar en la página de error (`goHome`). */
export function useLeaveHome(orderId: string): () => void {
  const router = useRouter()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return useCallback(
    () => void goHome(router, orderId, () => mounted.current, true),
    [router, orderId],
  )
}
