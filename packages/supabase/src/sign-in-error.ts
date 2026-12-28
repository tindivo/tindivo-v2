/** El `code` del error cuando otra pestaña está congelada a mitad de escribir la sesión (`WriteStuckError`). */
export const WRITE_STUCK = 'session_write_stuck'

/**
 * Lo que se le dice a quien no pudo entrar. Con una pestaña atascada no entró nadie más, y cerrarla lo arregla. Va por
 * `code` y no por el 503, que también lo da el servidor. La web del cliente no lo usa: traduce los errores en
 * `persistence.ts`.
 */
export function signInErrorMessage(error: { message: string; code?: string }): string {
  return error.code === WRITE_STUCK
    ? 'Cierra las otras pestañas de Tindivo e intenta de nuevo.'
    : error.message
}
