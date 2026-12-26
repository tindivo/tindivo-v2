/**
 * La cuenta que enseñaba Cuenta al tocar «Borrar mi cuenta»: es la que se borra, aunque antes de abrir el panel haya
 * entrado otra persona en otra pestaña. Va en `sessionStorage` (de esta pestaña) para no dejarla en la dirección, y se
 * lee una sola vez: un valor viejo no puede impedir después que otra persona borre la suya.
 */
const KEY = 'tindivo:delete-account-of'

export function rememberShownAccount(userId: string | undefined): void {
  try {
    if (userId) sessionStorage.setItem(KEY, userId)
  } catch {
    // Sin storage: el panel toma la de la sesión, como al entrar directo.
  }
}

/** La lee y la olvida. */
export function takeShownAccount(): string | null {
  try {
    const userId = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return userId
  } catch {
    return null
  }
}
