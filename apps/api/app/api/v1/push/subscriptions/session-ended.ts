import { DomainError } from '@tindivo/core'

/** 23503: la sesión se cerró entre que se verificó el token y se escribió la fila (0312). */
export function throwIfSessionEnded(error: { code?: string } | null): void {
  if (error?.code === '23503') throw new DomainError('Sesión inválida o expirada', 'unauthorized')
}
