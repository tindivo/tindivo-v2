'use client'

import { type RefObject, useEffect, useRef } from 'react'

/** ¿Sigue la pantalla ahí? Para lo que termina después de una espera. */
export function useMounted(): RefObject<boolean> {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}
