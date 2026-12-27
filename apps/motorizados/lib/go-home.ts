/**
 * Volver al inicio desde la ficha sin acabar en la página de error del navegador (M-1).
 *
 * Next navega a una ruta que no tiene pidiéndola a la web, y si esa petición falla hace una carga completa: sin señal,
 * la página de error. Por eso se comprueba antes, y si la web no contesta solo se vuelve cuando el inicio sigue en
 * memoria: la ficha se abrió desde su tarjeta y es la entrada anterior del historial.
 */

/** Los pedidos abiertos desde una tarjeta en esta carga de la app. Una recarga o un aviso push empiezan de cero. */
const opened = new Set<string>()

export function rememberOpened(orderId: string): void {
  opened.add(orderId)
}

export function resetOpenedForTests(): void {
  opened.clear()
}

const PROBE_TIMEOUT_MS = 4000

/** ¿Contesta la web? `navigator.onLine` solo sirve para el no: con wifi sin internet dice que sí. */
export async function isHomeReachable(): Promise<boolean> {
  if (!navigator.onLine) return false
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS)
  try {
    return (await fetch('/', { method: 'HEAD', cache: 'no-store', signal: abort.signal })).ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

type HomeRouter = { replace: (href: string) => void; back: () => void }

/** Va al inicio si se puede. Con `false` no se movió. `isCurrent`: la pantalla que lo pidió sigue ahí. */
export async function goHome(
  router: HomeRouter,
  orderId: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  const reachable = await isHomeReachable()
  if (!isCurrent()) return true
  if (reachable) router.replace('/')
  else if (opened.has(orderId)) router.back()
  else return false
  return true
}
