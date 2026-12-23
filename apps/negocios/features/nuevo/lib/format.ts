import { ApiError } from '@tindivo/api-client'

export function num(v: string): number {
  const n = Number.parseFloat(v.replace(',', '.'))
  return Number.isFinite(n) ? n : 0
}

export function isReferenceValid(reference: string, deliveryMethod: string): boolean {
  if (deliveryMethod !== 'delivery') return true
  return reference.trim().length >= 5
}

const KEY_STORAGE = 'tindivo:new-order-attempt'

/** Pasado este rato desde el primer envío sin confirmar, ya no se puede suponer que el siguiente es su reintento. */
const RETRY_WINDOW_MS = 10 * 60_000

export interface Attempt {
  key: string
  /** Hay un envío anterior con esta clave del que no se sabe si entró. */
  isRetry: boolean
  /** Ese envío es de hace rato: si el servidor lo repite, hay que decirlo en vez de darlo por nuevo. */
  isOld: boolean
}

/**
 * Empieza un envío y deja su clave guardada ANTES de que salga: sobrevive a un corte de red y a
 * recargar la página. Lo guardado significa «envío sin confirmar»; quien envía llama a
 * `clearAttempt` en cuanto el servidor da una respuesta definitiva. La clave no caduca aquí: solo
 * el servidor sabe si aquel envío entró, y cambiarla a ciegas es lo que duplicaba.
 */
export function beginAttempt(): Attempt {
  const [stored, at] = (sessionStorage.getItem(KEY_STORAGE) ?? '').split('|')
  const key = stored || crypto.randomUUID()
  if (!stored) sessionStorage.setItem(KEY_STORAGE, `${key}|${Date.now()}`)
  return {
    key,
    isRetry: Boolean(stored),
    isOld: Boolean(stored) && Date.now() - Number(at) >= RETRY_WINDOW_MS,
  }
}

export function clearAttempt(): void {
  sessionStorage.removeItem(KEY_STORAGE)
}

export function mapFormError(err: unknown): string {
  // Sin respuesta (corte, plazo agotado) o con un 5xx no se sabe si el pedido entró: no se afirma
  // que falló. Reintentar es seguro porque viaja la misma clave (0311).
  if (!(err instanceof ApiError) || err.status >= 500) {
    return 'No sabemos si el pedido entró. Vuelve a tocar el botón: si ya entró, no se duplica.'
  }

  const detail = (err.problem?.detail ?? err.message ?? '').toLowerCase()

  if (detail.includes('suspendida') || detail.includes('is_blocked')) {
    return 'Cuenta de negocio suspendida. Contacta a soporte de Tindivo.'
  }
  if (detail.includes('inactivo') || detail.includes('is_active')) {
    return 'Tu negocio no está activo en este momento.'
  }
  if (detail.includes('prueba') || detail.includes('blacklisted')) {
    return 'Número de teléfono de prueba no permitido.'
  }
  if (detail.includes('bloqueado') || detail.includes('customer_is_blocked')) {
    return 'El cliente se encuentra bloqueado por políticas de seguridad.'
  }
  if (detail.includes('anticipado') || detail.includes('prepayment')) {
    return 'Este cliente requiere pago por adelantado (prepago).'
  }
  if (
    detail.includes('cerrado') ||
    detail.includes('horario') ||
    detail.includes('plataforma') ||
    detail.includes('22:30') ||
    detail.includes('reciben pedidos')
  ) {
    return err.problem?.detail ?? 'Ya no se reciben pedidos. El horario de atención ha finalizado.'
  }

  return err.problem?.detail ?? 'No se pudo procesar la solicitud.'
}
