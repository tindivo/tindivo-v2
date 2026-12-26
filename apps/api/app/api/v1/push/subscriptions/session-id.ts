import { DomainError } from '@tindivo/core'
import { z } from 'zod'

/**
 * La sesión de Supabase Auth de quien llama: el claim `session_id` de su token. Al cerrarla se borra sola la
 * suscripción atada a ella (0313, CAX-B-009). Solo con un token que `requireUser` ya verificó: aquí no se mira la firma.
 * `null` si el token no la trae; esa suscripción no se ata, pero sigue recibiendo.
 */
export function sessionIdOf(verifiedToken: string): string | null {
  try {
    const claims = Buffer.from(verifiedToken.split('.')[1] ?? '', 'base64url').toString('utf8')
    return z.object({ session_id: z.uuid() }).parse(JSON.parse(claims)).session_id
  } catch {
    return null
  }
}

/** 23503: la sesión se cerró entre que se verificó el token y se escribió la fila. */
export function throwIfSessionEnded(error: { code?: string } | null): void {
  if (error?.code === '23503') throw new DomainError('Sesión inválida o expirada', 'unauthorized')
}
