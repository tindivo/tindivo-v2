'use client'

import { ApiError } from '@tindivo/api-client'
import { useSyncExternalStore } from 'react'
import { api, apiWithToken } from '@/lib/api'
import { sessionAccount, subscribeAccountChange } from '@/lib/session-scope'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { captureTouch, signerForTouch } from '@/lib/transitions'

export type AvailabilityState = {
  available: boolean
  withinSchedule: boolean
}

/**
 * Indica si hay sesión Supabase activa. Mismo guard que usa
 * `use-push-subscription`: sin sesión, la request sale sin Bearer y el endpoint
 * responde 401. `getSession()` resuelve desde memoria/cookies sin hit de red.
 */
async function hasActiveSession(): Promise<boolean> {
  const { data } = await getSupabaseBrowser().auth.getSession()
  return Boolean(data.session)
}

// ─────────────────────────────────────────────────────────────────────────────
// STORE COMPARTIDO. Dos consumidores, una petición.
//
// `ShiftStatus` (en la barra superior, o sea en TODAS las rutas) lo lee, y
// `/perfil` lo lee y lo ESCRIBE. Con el estado dentro del hook eran dos
// instancias en `/perfil`: dos `GET /driver/availability`, dos suscripciones a
// `onAuthStateChange` y dos listeners de `visibilitychange`.
//
// Y algo peor que la duplicación: al apagar el turno desde `/perfil`, la barra
// de arriba se enteraba SOLO porque su propia instancia recargaba por su cuenta.
// Funcionaba por accidente. Ahora las dos leen el mismo snapshot y el cambio
// llega en el mismo render.
//
// SIGUE SIN ESTADO OPTIMISTA, y sigue siendo deliberado: `POST
// /driver/availability` valida el horario en el servidor y puede rechazar el
// cambio. Encender el interruptor y que rebote medio segundo después es peor que
// el instante de espera — el motorizado se queda creyendo que está disponible
// cuando no lo está. El store NO introduce optimismo.
// ─────────────────────────────────────────────────────────────────────────────

interface Snapshot {
  state: AvailabilityState | null
  loading: boolean
  busy: boolean
  error: string | null
}

const EMPTY: Snapshot = { state: null, loading: true, busy: false, error: null }

let snapshot: Snapshot = EMPTY
const listeners = new Set<() => void>()
let refCount = 0
let authSub: { unsubscribe: () => void } | null = null
let visibilityBound = false
/** Usuario para el que ya se cargó, para no repetir por cada evento de auth. */
let loadedFor: string | null = null
/**
 * Carga en vuelo. `start()` pide una vez y, unos milisegundos después,
 * `onAuthStateChange` entrega `INITIAL_SESSION` con `loadedFor` todavía en
 * `null`, así que pedía OTRA. Eran dos `GET /driver/availability` idénticos con
 * 23 ms de separación en cada arranque — medidos en build de producción, porque
 * en dev el remontaje de StrictMode los tapaba dentro de un tercero.
 *
 * `loadedFor` no bastaba para cerrarlo: se fija DENTRO del callback de auth, y
 * para entonces la primera carga solo está en vuelo, no terminada. Esto une las
 * dos a la misma promesa sin quitar ninguno de los dos caminos, que existen por
 * razones distintas y documentadas (arranque en frío vs. sesión que llega tarde).
 */
let inFlight: Promise<void> | null = null

/** `load()` compartido: si ya hay una carga en vuelo, se engancha a ella. */
function loadShared(): Promise<void> {
  if (inFlight) return inFlight
  const mine: Promise<void> = load().finally(() => {
    if (inFlight === mine) inFlight = null
  })
  inFlight = mine
  return mine
}

function emit(next: Snapshot): void {
  snapshot = next
  for (const l of listeners) l()
}

// Otra cuenta (D-005, R3): el estado de turno de la anterior no se le enseña a la nueva, ni lo que responda una
// lectura suya en vuelo. Si alguien sigue leyendo, se pide el de la nueva.
subscribeAccountChange(() => {
  loadedFor = null
  inFlight = null
  emit(EMPTY)
  if (refCount > 0) void loadShared()
})

async function load(): Promise<void> {
  // En arranque en frío la sesión todavía no está hidratada cuando el store
  // arranca. Sin este guard la request salía sin token, el 401 dejaba `state`
  // en null y la UI pintaba "No disponible" a un motorizado que en la BD SÍ
  // lo está — y el error se quedaba puesto hasta que mandara la app a
  // background y volviera, porque el único reintento era `visibilitychange`.
  //
  // Deliberadamente NO se apaga `loading`: la UI sigue en skeleton, que es
  // "todavía no sé", en vez de afirmar algo falso. El listener de
  // `onAuthStateChange` reintenta en cuanto la sesión aparece.
  const account = sessionAccount()
  if (!(await hasActiveSession())) return

  try {
    const r = await api.get<{ data: AvailabilityState }>('/driver/availability')
    if (sessionAccount() !== account) return
    emit({ ...snapshot, state: r.data, error: null, loading: false })
  } catch (err) {
    if (sessionAccount() !== account) return
    console.error('[availability] load failed', err)
    // Un fallo de LECTURA no se le enseña al motorizado: no ha pedido nada.
    // Solo los fallos de su propia acción (setAvailable) merecen mensaje.
    emit({ ...snapshot, error: null, loading: false })
  }
}

function onVisibility(): void {
  // Revalidar al volver a primer plano: el cron `close_drivers_outside_schedule`
  // puede haber apagado al motorizado mientras la app estaba en background, y
  // la pantalla seguiría mostrando "disponible" hasta el siguiente toque.
  if (document.visibilityState === 'visible') void loadShared()
}

function start(): void {
  void loadShared()

  // La sesión puede hidratarse (o renovarse, o llegar tras el login) después de
  // arrancar. Este es el reintento que convierte el skeleton en estado real.
  //
  // La clave por usuario evita recargar por cada evento: Supabase emite varios
  // seguidos con la misma sesión (`INITIAL_SESSION` y compañía), y cada uno
  // disparaba un GET idéntico.
  const { data } = getSupabaseBrowser().auth.onAuthStateChange((_event, session) => {
    if (!session) {
      // Sin reset, un logout seguido de login del MISMO motorizado no
      // recargaría: la clave seguiría coincidiendo.
      loadedFor = null
      return
    }
    if (loadedFor === session.user.id) return
    loadedFor = session.user.id
    void loadShared()
  })
  authSub = data.subscription

  document.addEventListener('visibilitychange', onVisibility)
  visibilityBound = true
}

function stop(): void {
  if (authSub !== null) {
    authSub.unsubscribe()
    authSub = null
  }
  if (visibilityBound) {
    document.removeEventListener('visibilitychange', onVisibility)
    visibilityBound = false
  }
}

async function setAvailable(next: boolean): Promise<boolean> {
  // DE QUIÉN ES EL TOQUE, en la primera línea (D-005, revisión ajena, cuarta pasada): antes se esperaba la sesión y
  // el POST salía con el token vigente al enviar. Si entraba B mientras tanto, B quedaba en turno (o fuera) sin
  // haberlo pedido, y el servidor no lo puede rechazar: el endpoint no va ligado a ningún pedido.
  const touch = captureTouch()
  if (snapshot.busy) return false
  const account = sessionAccount()
  emit({ ...snapshot, busy: true, error: null })
  try {
    const signer = await signerForTouch(touch)
    // Otra cuenta: no se envía nada, ni se le dice nada a la nueva.
    if (signer === 'stale') return false
    // Aquí el motorizado SÍ pidió algo, así que la falta de sesión se dice
    // en voz alta en vez de fallar con un 401 genérico.
    if (!signer) {
      emit({ ...snapshot, error: 'Tu sesión expiró. Vuelve a iniciar sesión.' })
      return false
    }
    await apiWithToken(signer.token).post('/driver/availability', { available: next })
    // `load()` a pelo, NO `loadShared()`: aquí acaba de cambiar el estado en el
    // servidor y hace falta una lectura NUEVA. Engancharse a una carga en vuelo
    // devolvería el valor de ANTES del POST.
    await load()
    return true
  } catch (err) {
    const msg =
      err instanceof ApiError ? (err.problem.detail ?? err.message) : 'No se pudo actualizar'
    console.error('[availability] set failed', err)
    // El error de la cuenta anterior no se le enseña a la nueva.
    if (sessionAccount() !== account) return false
    emit({ ...snapshot, error: msg })
    // Resincronizar con la verdad del servidor: el rechazo puede venir de
    // que otro camino (cron, otra pestaña) ya cambió el estado.
    await load()
    return false
  } finally {
    if (sessionAccount() === account) emit({ ...snapshot, busy: false })
  }
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  refCount += 1
  if (refCount === 1) start()
  return () => {
    listeners.delete(onChange)
    refCount -= 1
    if (refCount === 0) stop()
  }
}

/**
 * Estado de disponibilidad del motorizado, compartido entre /perfil (que lo
 * cambia) y la barra superior (que solo lo lee).
 *
 * Llamarlo N veces NO multiplica peticiones ni listeners.
 */
export function useAvailability() {
  const s = useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => EMPTY,
  )

  return {
    available: s.state?.available ?? false,
    withinSchedule: s.state?.withinSchedule ?? false,
    /** No puede activarse porque la plataforma está fuera de horario. */
    blocked: s.state ? !s.state.available && !s.state.withinSchedule : false,
    loading: s.loading,
    busy: s.busy,
    error: s.error,
    setAvailable,
    refresh: load,
  }
}
