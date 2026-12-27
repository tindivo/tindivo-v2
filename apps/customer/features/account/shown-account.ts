const PATH = '/borrar-cuenta'

/**
 * La cuenta con la que se abre /borrar-cuenta va en el `#` de su dirección: así la conservan la recarga, «adelante», una
 * pestaña nueva y un navegador sin almacenamiento, y otra persona que llega desde su Cuenta trae la suya (CAX-D-012).
 *
 * Es solo el final del id: basta para no confundir dos cuentas del mismo navegador y no lo deja entero en el historial.
 * El `#` no se envía al servidor.
 */
const markOf = (userId: string) => userId.slice(-8)

/** `userId`: la cuenta que enseña la pantalla. Sin ella, el panel toma la de la sesión y dice cuál es. */
export function deleteAccountHref(userId: string | null): string {
  return userId ? `${PATH}#${markOf(userId)}` : PATH
}

/** ¿Esta página se abrió para borrar otra cuenta que `userId`? */
export function openedForAnother(userId: string): boolean {
  const mark = window.location.hash.slice(1)
  return mark !== '' && mark !== markOf(userId)
}

/** Quien entró directo queda apuntado desde que se le enseña su cuenta. */
export function keepShownAccount(userId: string): void {
  window.history.replaceState(null, '', deleteAccountHref(userId))
}
