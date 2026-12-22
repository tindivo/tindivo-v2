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

/** Pasado este rato desde el último envío, ya no se puede suponer que el siguiente es su reintento. */
const RETRY_WINDOW_MS = 10 * 60_000

export type Attempt =
  /** `isRetry`: hay un envío anterior con esta clave del que no se sabe si entró. */
  | { stale: false; key: string; isRetry: boolean }
  /** Quedó un envío sin confirmar de hace rato: hay que mirar el tablero antes de enviar. */
  | { stale: true }

/**
 * Empieza un envío y deja su clave guardada ANTES de que salga: sobrevive a un corte de red y a
 * recargar la página. Lo guardado significa «envío sin confirmar»; quien envía llama a
 * `clearAttempt` en cuanto el servidor da una respuesta definitiva.
 */
export function beginAttempt(): Attempt {
  const [stored, at] = (sessionStorage.getItem(KEY_STORAGE) ?? '').split('|')
  if (stored && Date.now() - Number(at) >= RETRY_WINDOW_MS) return { stale: true }
  const key = stored || crypto.randomUUID()
  sessionStorage.setItem(KEY_STORAGE, `${key}|${Date.now()}`)
  return { stale: false, key, isRetry: Boolean(stored) }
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
