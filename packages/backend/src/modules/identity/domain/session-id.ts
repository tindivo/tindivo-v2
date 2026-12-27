import { z } from 'zod'

const ClaimsSchema = z.object({ session_id: z.uuid() })

/**
 * La sesión de Supabase Auth de quien llama: el claim `session_id` de su token, el mismo hasta que se vuelva a entrar en
 * ese aparato. Al cerrarla se borran solos los registros de avisos atados a ella (0312, CAX-B-009), y con ella la base sabe
 * si quien confirma un aviso de pedido manual es quien lo vio (0311, CAX-A-006). Solo con un token ya verificado: aquí no se
 * mira la firma. `null` si el token no la trae; ese registro no se ata, pero sigue recibiendo.
 */
export function sessionIdOf(verifiedToken: string): string | null {
  try {
    const claims = Buffer.from(verifiedToken.split('.')[1] ?? '', 'base64url').toString('utf8')
    return ClaimsSchema.parse(JSON.parse(claims)).session_id
  } catch {
    return null
  }
}
