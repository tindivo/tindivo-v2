import {
  claimCustomerPhone,
  loadPhoneSettings,
  phoneClaimProblem,
} from '@tindivo/backend/identity/http'
import {
  DEV_OTP_CODE,
  OTP_DEV_SIMULATION,
  twilioClient,
  VERIFY_SERVICE_SID,
} from '@tindivo/backend/identity/twilio'
import { VerifyPhoneCodeRequestSchema } from '@tindivo/contracts'
import { requireRole } from '@/lib/http/auth'
import { handleOptions } from '@/lib/http/cors'
import { privateHeaders } from '@/lib/http/private-response'
import { handleError, ok, problem } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * POST /customer/phone/verify
 * Verifica el código OTP recibido contra Twilio Verify.
 * Si es válido, marca el teléfono como verificado en customer_profiles.
 */
export async function POST(req: Request): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { user } = await requireRole(req, 'customer')
    const { phone, code } = VerifyPhoneCodeRequestSchema.parse(await req.json())
    const fullPhone = `+51${phone}`

    /*
     * SIMULACRO LOCAL. Sin Twilio y fuera de producción, el veredicto lo da
     * `DEV_OTP_CODE` en vez del proveedor; de ahí para abajo el camino es el
     * mismo, y eso es lo importante: el perfil se sella con el MISMO código de
     * esta función, no con un atajo aparte que podría divergir del de verdad.
     *
     * Un código que no sea el maestro se rechaza igual que uno malo de Twilio,
     * con el mismo mensaje, para que la pantalla de error también se pueda
     * probar. El detalle de los dos candados está en `packages/backend/src/modules/identity/infra/twilio-client.ts`.
     */
    if (!twilioClient) {
      if (!OTP_DEV_SIMULATION) {
        return problem('internal_error', {
          detail: 'Verificación de teléfono no disponible temporalmente.',
          requestId,
          headers: privateHeaders(req),
        })
      }
      if (code !== DEV_OTP_CODE) {
        return problem('validation_error', {
          detail: 'Código incorrecto o expirado. Solicita uno nuevo.',
          requestId,
          headers: privateHeaders(req),
        })
      }
    } else {
      // Twilio Verify Check: el SDK lanza excepción (HTTP 404/400) cuando el
      // código expiró o es inválido. Envolvemos en try/catch específico para
      // devolver un 400 controlado en vez de un 500 genérico.
      let check: { status: string }
      try {
        const result = await twilioClient.verify.v2
          .services(VERIFY_SERVICE_SID)
          .verificationChecks.create({
            to: fullPhone,
            code,
          })
        check = result
      } catch (_twilioError) {
        // Código incorrecto, expirado, o teléfono no tiene verificación pendiente.
        return problem('validation_error', {
          detail: 'Código incorrecto o expirado. Solicita uno nuevo.',
          requestId,
          headers: privateHeaders(req),
        })
      }

      if (check.status !== 'approved') {
        return problem('validation_error', {
          detail: 'Código incorrecto o expirado. Solicita uno nuevo.',
          requestId,
          headers: privateHeaders(req),
        })
      }
    }

    const service = createServiceClient()
    const result = await claimCustomerPhone(service, user.id, fullPhone)
    const conflict = phoneClaimProblem(result, requestId, privateHeaders(req), {
      offerTransfer: (await loadPhoneSettings(service)).transferEnabled,
    })
    if (conflict) return conflict

    return ok({ verified: true, phone: fullPhone }, { status: 200, headers: privateHeaders(req) })
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
