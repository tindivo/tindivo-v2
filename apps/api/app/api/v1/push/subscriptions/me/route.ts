import { sessionIdOf } from '@tindivo/backend/identity'
import { createLogger } from '@tindivo/backend/shared'
import { z } from 'zod'
import { requireUser } from '@/lib/http/auth'
import { corsHeaders, handleOptions } from '@/lib/http/cors'
import { handleError, ok } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { createServiceClient } from '@/lib/supabase/service'
import { throwIfSessionEnded } from '../session-ended'

const log = createLogger({ module: 'push-subscriptions' })

export const dynamic = 'force-dynamic'

/**
 * ¿Los avisos de este navegador son míos? La web lo pregunta al abrirse, y aquí se ata la suscripción a la sesión que
 * hay ahora: así quedan atadas las de antes de la 0312 y las de quien volvió a entrar, sin que la web haga nada.
 */
export async function GET(req: Request): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user, token } = await requireUser(req)
    const url = new URL(req.url)
    const endpoint = z.string().url().max(1000).parse(url.searchParams.get('endpoint'))
    const service = createServiceClient()

    const { data, error } = await service
      .from('push_subscriptions')
      .select('user_id, session_id')
      .eq('endpoint', endpoint)
      .maybeSingle()

    if (error) throw new Error(error.message)

    const sessionId = sessionIdOf(token)
    if (data?.user_id === user.id && sessionId && data.session_id !== sessionId) {
      const { error: linkError } = await service
        .from('push_subscriptions')
        .update({ session_id: sessionId })
        .eq('user_id', user.id)
        .eq('endpoint', endpoint)
      throwIfSessionEnded(linkError)
      // La respuesta sigue siendo cierta y se vuelve a intentar la próxima vez que se abra la web.
      if (linkError) log.error('subscription_link_failed', { requestId, error: linkError })
    }

    return ok(
      { owned: data ? data.user_id === user.id : false, exists: Boolean(data) },
      { headers: corsHeaders(req) },
    )
  } catch (err) {
    return handleError(err, requestId, req)
  }
}

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}
