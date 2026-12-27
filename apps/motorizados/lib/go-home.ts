/**
 * Volver al inicio desde una ficha sin acabar en la página de error del navegador (M-1).
 *
 * Next navega a una ruta que no tiene pidiéndola a la web, y si esa petición falla hace una carga completa: sin señal,
 * la página de error. Si la ficha se abrió desde su tarjeta, el inicio es la entrada anterior del historial y sigue en
 * memoria: se vuelve a él sin red. Si no, primero se comprueba que la web contesta.
 */

/** De dónde se abrió cada ficha en esta carga de la app. Una recarga o un aviso push empiezan de cero. */
const opened = new Map<string, 'home' | 'history'>()

/** Ya se está saliendo: un segundo toque no vuelve atrás otra vez. */
let leavingUntil = 0
const LEAVING_MS = 2000

export function rememberOpened(orderId: string, from: 'home' | 'history' = 'home'): void {
  opened.set(orderId, from)
  leavingUntil = 0
}

/** Alguien quiso salir y la web no contestó: `OfflineBanner` lo dice, aunque el teléfono crea que hay internet. */
let unreachable = false
let hideTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
const UNREACHABLE_MS = 5000

function setUnreachable(next: boolean): void {
  clearTimeout(hideTimer)
  if (next) hideTimer = setTimeout(() => setUnreachable(false), UNREACHABLE_MS)
  if (unreachable === next) return
  unreachable = next
  for (const listener of listeners) listener()
}

export function subscribeUnreachable(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function isUnreachable(): boolean {
  return unreachable
}

export function resetGoHomeForTests(): void {
  opened.clear()
  leavingUntil = 0
  setUnreachable(false)
}

const PROBE_TIMEOUT_MS = 4000

/** ¿Contesta la web? `navigator.onLine` solo sirve para el no: con wifi sin internet dice que sí. */
async function isHomeReachable(): Promise<boolean> {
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

/**
 * Va al inicio si se puede. `mayLeave` se mira justo antes de moverse: la pantalla sigue ahí y aún toca salir.
 * `tapped`: lo pidió la persona, así que si no se puede se le dice. `previous`: es la flecha, que desde el historial
 * vuelve al historial.
 */
export async function goHome(
  router: HomeRouter,
  orderId: string,
  mayLeave: () => boolean,
  { tapped = false, previous = false }: { tapped?: boolean; previous?: boolean } = {},
): Promise<void> {
  const from = opened.get(orderId)
  const inMemory = from === 'home' || (previous && from != null)
  const possible = inMemory || (await isHomeReachable())
  if (!mayLeave() || Date.now() < leavingUntil) return
  if (!possible) {
    if (tapped) setUnreachable(true)
    return
  }
  setUnreachable(false)
  leavingUntil = Date.now() + LEAVING_MS
  if (inMemory) router.back()
  else router.replace('/')
}
