import { ApiError } from '@tindivo/api-client'
import { UPLOAD_CACHE_CONTROL } from '@tindivo/images'
import { apiFor } from '@/lib/api'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/** Una captura elegida. Su marca se fija en el primer envío: un reintento manda la misma ruta, no otra. */
export interface ChosenProof {
  file: File
  tag?: string
  uploaded?: boolean
}

/**
 * La marca con que se enviará, `<intento>-<ms>`, para anotarla antes (`lib/proof-note.ts`). Es la que ya tenía, salvo que
 * el pedido haya cambiado de intento: el servidor solo admite rutas del que toca.
 */
export function tagProof(proof: ChosenProof, proofAttempt: number): string {
  if (!proof.tag || Number.parseInt(proof.tag, 10) !== proofAttempt + 1) {
    proof.tag = `${proofAttempt + 1}-${Date.now()}`
    proof.uploaded = false
  }
  return proof.tag
}

/**
 * - `sent`: el servidor la tiene.
 * - `uncertain`: se mandó confirmar y no se sabe qué hizo el servidor.
 * - `offline`, `failed`: no se llegó a confirmar, o el servidor no aceptó este archivo; `offline` es la conexión.
 * - `notAwaiting`: el pedido ya no espera el pago.
 * - `signedOut`: no hay sesión, o es de otra cuenta.
 */
export type ProofSendResult =
  | 'sent'
  | 'uncertain'
  | 'offline'
  | 'failed'
  | 'notAwaiting'
  | 'signedOut'

/** Lo que se espera a la subida: Storage no trae plazo, y sin él «Enviando…» puede no acabar nunca. */
const PLAZO_SUBIDA_MS = 90_000

function extension(type: string): string {
  if (type === 'image/png') return 'png'
  return type === 'image/webp' ? 'webp' : 'jpg'
}

type UploadError = { message: string; statusCode?: string }

async function subir(path: string, file: File): Promise<UploadError | null> {
  let reloj: ReturnType<typeof setTimeout> | undefined
  const plazo = new Promise<UploadError>((resolve) => {
    reloj = setTimeout(() => resolve({ message: 'sin respuesta' }), PLAZO_SUBIDA_MS)
  })
  const subida = getSupabaseBrowser()
    .storage.from('payment-proofs')
    .upload(path, file, { contentType: file.type, cacheControl: UPLOAD_CACHE_CONTROL })
    .then(({ error }) => error)
  try {
    return await Promise.race([subida, plazo])
  } finally {
    clearTimeout(reloj)
  }
}

/** Storage ya tiene ese archivo: subió antes y se perdió la respuesta. */
const yaEstaba = (e: UploadError) => e.statusCode === '409' || /already exists/i.test(e.message)

/** ¿Contestó la API que no? Un 408, un 429 o un 5xx no dicen nada de la captura. */
const esNegativa = (e: unknown): e is ApiError =>
  e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429

/**
 * Sube la captura y la confirma, como `ProofSender` en Android. Repetirlo con el mismo `proof` no la sube dos veces ni
 * gasta otro intento: el servidor admite confirmar otra vez la misma ruta (0248). Nunca lanza.
 *
 * `account` es la cuenta que abrió la pantalla: con la sesión de otra no se envía nada. `orderId` es `null` mientras no
 * se pudo leer de quién es el pedido, y sin él no hay ruta válida. `tag` es la de {@link tagProof}.
 */
export async function sendProof(
  proof: ChosenProof,
  order: { account: string | null; orderId: string | null; tag: string },
): Promise<ProofSendResult> {
  const { account, orderId, tag } = order
  const path = `${account}/${orderId}/attempt-${tag}.${extension(proof.file.type)}`
  try {
    const { data } = await getSupabaseBrowser().auth.getSession()
    if (!account || data.session?.user.id !== account) return 'signedOut'
    if (!orderId) return 'offline'
    if (!proof.uploaded) {
      const error = await subir(path, proof.file)
      if (error && !yaEstaba(error)) return error.statusCode ? 'failed' : 'offline'
      proof.uploaded = true
    }
  } catch {
    return 'offline'
  }
  try {
    await apiFor(account).post(`/customer/orders/${orderId}/prepay-proof`, { path })
    return 'sent'
  } catch (e) {
    if (!esNegativa(e)) return 'uncertain'
    if (e.status === 401) return 'signedOut'
    // Esa ruta ya no sirve: el siguiente envío empieza con otra.
    proof.tag = undefined
    proof.uploaded = false
    return e.status === 409 ? 'notAwaiting' : 'failed'
  }
}
