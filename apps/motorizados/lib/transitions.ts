'use client'

import { ApiError, ApiHttpError } from '@tindivo/api-client'
import { apiWithToken } from './api'
import {
  directDone,
  doneAfter,
  earlierSettled,
  endDirect,
  isDirectDone,
  isDirectInFlight,
  isEarlierInFlight,
  isFollowedInFlight,
  isTravelling,
  startDirect,
} from './direct-actions'
import {
  dismissDiscardedDelivery,
  listDiscardedDeliveries,
  recordDiscardedDelivery,
} from './discarded-deliveries'
import { type Turn, withFlushTurn } from './flush-turn'
import {
  adoptLegacy,
  CLOSES_ORDER,
  enqueue,
  hold,
  isHeld,
  legacyToCheck,
  markLegacyChecked,
  peekAll,
  type QueuedTransition,
  remove,
  takePlace,
  unhold,
  updateQueued,
} from './offline-queue'
import { isCollectedAtDoor } from './orders/already-charged'
import { reconcileWithOrder } from './reconcile'
import { sessionEpoch, sessionOwner } from './session-scope'
import { getSupabaseBrowser } from './supabase/client'
import type { OrderDetailResponse } from './types'

/**
 * Quién firma: el `user.id` y el token de UNA SOLA lectura de la sesión de Supabase (D-005, R2 de la versión final).
 * Comprobar el dueño con una lectura y pedir el token con otra deja una ventana en la que la cuenta cambia y lo de A
 * sale firmado por B. `null`: no hay sesión.
 */
interface Signer {
  ownerId: string
  token: string | null
}

async function readSigner(): Promise<Signer | null> {
  try {
    const { data } = await getSupabaseBrowser().auth.getSession()
    const session = data.session
    return session ? { ownerId: session.user.id, token: session.access_token ?? null } : null
  } catch {
    return null
  }
}

/**
 * De quién es un gesto y en qué sesión se hizo. SE FIJA AL TOCAR, antes del primer `await` del gesto (D-005, R3 de
 * Codex): la llegada a la puerta espera el GPS, y si la identidad se leía después, un toque de A con B ya dentro salía
 * a nombre de B.
 */
export interface Touch {
  readonly epoch: number
  readonly owner: string | null
}

export function captureTouch(): Touch {
  return { epoch: sessionEpoch(), owner: sessionOwner() }
}

/**
 * Con qué firmar lo que se tocó con `touch`, o `'stale'` si la sesión ya no es la de ese toque: cambió de época (otra
 * cuenta, o la misma tras salir y volver), o la lectura de la sesión devuelve otra cuenta. `null` si no hay sesión
 * legible (sin señal y con el token vencido, p. ej.): entonces el dueño es el del toque.
 */
export async function signerForTouch(touch: Touch): Promise<Signer | null | 'stale'> {
  const signer = await readSigner()
  if (sessionEpoch() !== touch.epoch) return 'stale'
  if (signer && touch.owner != null && signer.ownerId !== touch.owner) return 'stale'
  return signer
}

/**
 * Lo que devuelve una transición:
 *
 * - `ok`: el servidor la registró.
 * - `queued`: no se sabe si quedó, y está en la cola a nombre de quien tocó: falló por red o con un error que no es de la
 *   API o, si cierra el pedido, con un fallo pasajero del servidor (`isUndecided`). Lo que cierra el pedido se ve en un
 *   aviso de «pendiente»: quien llama no lo celebra.
 * - `stale`: quien llama NO pinta nada (ni éxito, ni error, ni nada del pedido): lo vería la cuenta que entró después
 *   (revisión ajena del lote D, punto 2). No dice qué pasó con la transición, solo que ya no es asunto de esta pantalla:
 *   - la sesión ya no era la del toque al ir a enviar (otra época, o la lectura devuelve otra cuenta): no se envió
 *     nada. Una entrega o un «no apareció» queda en la cola a nombre de quien tocó, que la envía al volver, o con su
 *     aviso si no cupo (K2). Si al tocar aún no se sabía quién era, queda sin dueño hasta que el servidor lo diga. Lo
 *     demás no se encola;
 *   - la sesión cambió (otra época) y el servidor la registró: hecha, a nombre de quien tocó;
 *   - la sesión cambió y no se sabe si quedó (sin red, o un fallo pasajero del servidor: `isUndecided`): encolada a
 *     nombre de quien tocó, que al volver la reenvía o descubre que ya estaba (CAX-D-004);
 *   - la sesión cambió y el servidor la RECHAZÓ, o no se sabe de una acción que no se encola (`take`) o sin dueño: no
 *     queda encolada. Si era una entrega o un «no apareció» rechazado y hay dueño, queda el aviso de D-004 a nombre de
 *     quien tocó, que lo ve al volver. Las demás no dejan rastro: al volver, quien tocó ve el pedido tal como lo tiene
 *     el servidor.
 */
export type TransitionResult = 'ok' | 'queued' | 'stale'

/**
 * Acciones que NO se encolan aunque no haya red.
 *
 * `take` es la única transición que COMPITE: dos motorizados pueden ir a por el
 * mismo pedido y solo uno se lo lleva. Encolarla y pintar el avance optimista le
 * promete un viaje que quizá ya tiene dueño, y el desengaño no llega al volver
 * la conexión sino minutos después, en el local. Sin red no se toma: se dice, y
 * quien lo intentó vuelve a intentarlo.
 *
 * El motivo es de la ACCIÓN, no de la pantalla, así que vale igual para el
 * gesto de la bandeja y para el botón de la ficha.
 */
const NEVER_QUEUED = new Set(['take'])

/** El cuerpo de la petición. `planned` es solo para comparar al reconciliar (`DeliverPayment`): no viaja. */
function requestBody(action: string, params: Record<string, unknown>): Record<string, unknown> {
  const { planned: _planned, ...sent } = params
  return { action, ...sent }
}

/** Lo que aguanta un «soltar» en la cola: un corte corto. */
const RELEASE_TTL_MS = 10 * 60_000

/**
 * «Soltar» es lo único de la cola que es una INTENCIÓN y no un hecho: enviado tarde, quita a mitad de viaje un pedido
 * que el motorizado siguió llevando, quizá desde otro teléfono. Por eso caduca al poco rato, y entonces se le avisa si
 * sigue a su cargo. Llegar, recoger y llegar a la puerta ya pasaron, y la entrega que va detrás los necesita: no
 * caducan. Lo que cierra el pedido, tampoco.
 *
 * Sin `touchedAt` (guardado por una versión anterior) no se sabe cuándo se tocó: cuenta como caducado.
 */
function isExpiredRelease(item: QueuedTransition): boolean {
  if (item.action !== 'release') return false
  // En valor absoluto: con el reloj atrasado, la hora guardada queda en el futuro y no caducaría.
  return item.touchedAt == null || Math.abs(Date.now() - item.touchedAt) > RELEASE_TTL_MS
}

type Placed = Pick<QueuedTransition, 'action' | 'ownerId' | 'orderId' | 'ts' | 'touchedAt'>

/**
 * Lo que el servidor ya registró de ese pedido, tocado después (`ts`), dejó sin sentido esta acción (D-R2-3), y no hay
 * nada que avisar:
 *
 * - un «soltar»: siguió con él;
 * - una llegada o un recojo: después lo soltó, y si lo volvió a tomar es otro viaje. Lo que cierra el pedido nunca se
 *   retira así: es dinero. Sin `touchedAt` la guardó la versión anterior, que ponía la hora del reloj y no su sitio: con
 *   el reloj atrasado parecería de antes, y sin su recojo la entrega se negaría.
 */
function isOvertaken(item: Placed): boolean {
  if (CLOSES_ORDER.has(item.action)) return false
  const later = doneAfter(item)
  if (item.action === 'release') return later.length > 0
  return item.touchedAt != null && later.some((d) => d.action === 'release' || d.action === 'take')
}

/**
 * Lo anterior, o un «soltar» con algo posterior de ese pedido aún en la cola: también siguió con él. Lo guardado que
 * todavía espera para salir (`hold`) no cuenta aún: el servidor puede negarlo.
 */
function isObsolete(item: Placed): boolean {
  return (
    isOvertaken(item) ||
    (item.action === 'release' &&
      peekAll().some(
        (i) =>
          i.ownerId === item.ownerId &&
          i.orderId === item.orderId &&
          i.ts > item.ts &&
          !isTravelling(i),
      ))
  )
}

function retire(key: string): void {
  remove(key)
  dismissDiscardedDelivery(key)
}

/** Queda en la cola, o ya lo estaba. */
function keep(item: QueuedTransition): boolean {
  return peekAll().some((i) => i.key === item.key) || enqueue(item)
}

/**
 * El servidor registró esta acción: se apunta, y se retira lo que deja sin sentido. Se mira la cola AHORA, no al tocar:
 * un «soltar» tocado antes pudo guardarse mientras esta viajaba.
 */
function settle(done: {
  key: string
  orderId: string
  action: string
  ts: number
  ownerId?: string | null
}): void {
  const { ownerId } = done
  if (ownerId) {
    directDone({ ...done, ownerId })
    for (const i of peekAll()) {
      if (i.ownerId === ownerId && i.orderId === done.orderId && i.ts < done.ts && isOvertaken(i)) {
        retire(i.key)
      }
    }
  }
  dismissSettledNotices(done)
}

/**
 * Quita los avisos de ese pedido que ya no son ciertos: los «no se soltó» (acaba de soltarlo, o de seguir con él) y, si
 * quedó cerrado, los «no se registró» y «no sabemos si se registró».
 */
function dismissSettledNotices({ orderId, action }: { orderId: string; action: string }): void {
  for (const d of listDiscardedDeliveries()) {
    if (d.orderId !== orderId) continue
    if (d.pending) continue
    if (d.action === 'release' || CLOSES_ORDER.has(action)) dismissDiscardedDelivery(d.key)
  }
}

/**
 * Deja el aviso de una acción que cierra el pedido, o de un «soltar». Las demás no avisan. Con `pending` (sigue en la
 * cola) o `unsaved` (no se pudo guardar) aún no se sabe. Si no, no quedó y `detail` es el motivo; `atDoor`, si es una
 * entrega que se cobra en la puerta.
 */
function leaveNotice(
  item: Omit<QueuedTransition, 'params' | 'ts'>,
  detail: string,
  flag?: 'pending' | 'unsaved' | 'atDoor' | false,
): void {
  const { action } = item
  if (!(CLOSES_ORDER.has(action) || action === 'release') || !item.ownerId) return
  recordDiscardedDelivery({
    key: item.key,
    orderId: item.orderId,
    shortId: item.shortId ?? null,
    detail,
    at: Date.now(),
    ownerId: item.ownerId,
    ...(action === 'no_show' || action === 'release' ? { action } : {}),
    ...(flag ? { [flag]: true as const } : {}),
  })
}

/** Los errores que ya se dicen en un aviso. */
const noticed = new WeakSet<Error>()

/** ¿Este fallo ya está dicho en un aviso que no se va solo? Entonces la pantalla no lo repite. */
export function isNoticed(err: unknown): boolean {
  return err instanceof Error && noticed.has(err)
}

/** Va a cerrar el pedido otra vez: el «no se registró» del intento anterior ya lo leyó. */
function dismissRejected(orderId: string): void {
  for (const d of listDiscardedDeliveries()) {
    if (d.orderId === orderId && d.action !== 'release' && !d.pending && !d.unsaved) {
      dismissDiscardedDelivery(d.key)
    }
  }
}

/**
 * Guarda lo que cierra el pedido ANTES de enviarlo (CAX-D-004): si la app se cierra con la petición en el aire, es dinero
 * cobrado que nadie más sabe. Si no cabe, sale igual (nunca se frena una entrega en la puerta) y se avisa mientras no se
 * sepa qué pasó.
 */
function saveBeforeSending(item: QueuedTransition): void {
  if (CLOSES_ORDER.has(item.action) && !hold(item)) leaveNotice(item, '', 'unsaved')
}

/**
 * Postea una transición. Si falla por RED (no por validación del servidor),
 * la encola con su Idempotency-Key y devuelve 'queued' — la UI avanza optimista.
 * Si el teléfono no puede guardarla, relanza el fallo de red: no se da por hecho lo que nadie va a enviar.
 * Los ApiError (4xx/5xx) se relanzan para que la hoja los diga, y las
 * acciones de `NEVER_QUEUED` relanzan también los fallos de red. Si la sesión
 * cambió entretanto, devuelve 'stale' en vez de resultado o error (ver
 * `TransitionResult`).
 *
 * LO QUE CIERRA EL PEDIDO NO DEPENDE DE LA PANTALLA (CAX-D-004): puede haberse ido cuando llega la respuesta. Un 5xx o un
 * 401 lo encolan, como la falta de red; un rechazo se relanza, pero antes se comprueba que no estuviera ya hecho
 * (`afterRejection`) y queda en un aviso que no se va solo (`isNoticed`: la pantalla no lo repite).
 *
 * `meta.shortId` viaja con el item encolado para poder nombrar el pedido si al reconectar el servidor lo niega.
 *
 * `meta.touch` es la identidad del gesto (`captureTouch`), fijada al tocar. Quien espere algo antes de llamar (el GPS
 * de la llegada) la captura ANTES de esa espera y la pasa aquí. Sin ella, se fija al entrar.
 *
 * Si algo tocado antes de ese pedido aún va de camino, espera a saber qué pasó, 20 s como mucho (`earlierSettled`). Un
 * «soltar» no espera. Lo que cierra el pedido se guarda al tocarlo, antes de esperar y de enviar (`saveBeforeSending`):
 * mientras tanto puede entrar otra cuenta o cerrarse la app. Lo guardado sale con su misma clave, y solo si esta llamada
 * ya no lo lleva.
 */
export async function postTransition(
  orderId: string,
  action: string,
  params: Record<string, unknown> = {},
  meta: { shortId?: string; touch?: Touch } = {},
): Promise<TransitionResult> {
  const key = crypto.randomUUID()
  // Quién, cuándo y en qué sitio: antes de la primera espera. Desde aquí, lo guardado de este pedido espera a esta acción.
  const touch = meta.touch ?? captureTouch()
  const touchedAt = Date.now()
  const ts = takePlace()
  const place = { key, orderId, action, ts }
  startDirect(place)
  const { shortId } = meta
  if (CLOSES_ORDER.has(action)) dismissRejected(orderId)
  // Sin dueño todavía (la app acaba de arrancar), se guarda sin él, y se le pone al leer la sesión.
  saveBeforeSending({ ...place, shortId, ownerId: touch.owner ?? undefined, params, touchedAt })
  try {
    if (action !== 'release' && isEarlierInFlight(orderId, ts)) {
      await earlierSettled(orderId, ts)
      if (isDirectDone(key)) return sessionEpoch() === touch.epoch ? 'ok' : 'stale'
      // Empieza a viajar ahora.
      startDirect(place)
    }
    return await sendDirect({ ...place, params, shortId, touch, touchedAt })
  } finally {
    endDirect(key)
    unhold(key)
  }
}

async function sendDirect({
  key,
  orderId,
  action,
  params,
  shortId,
  touch,
  ts,
  touchedAt,
}: {
  key: string
  orderId: string
  action: string
  params: Record<string, unknown>
  shortId?: string
  touch: Touch
  ts: number
  touchedAt: number
}): Promise<TransitionResult> {
  // LO QUE SE FIJA AL TOCAR ES EL DUEÑO (D-005), y la época con que se tocó. El encolado y la resolución usan ese
  // dueño, no el vigente: si A toca, entra B mientras la petición espera y falla por red, el elemento sigue siendo de
  // A. Este envío firma con el token de la misma lectura de sesión que dio el dueño; el reenvío desde la cola vuelve a
  // leer la sesión y solo envía si es la de ese dueño (`flushQueue`).
  const { epoch } = touch
  const signer = await signerForTouch(touch)
  // La sesión ya no es la del toque: no se firma a nombre de otra cuenta lo que tocó la anterior, ni se le enseña nada.
  // Solo lo que cierra el pedido se queda, a nombre de quien tocó: sale cuando vuelva (K2).
  if (signer === 'stale') {
    if (CLOSES_ORDER.has(action) && touch.owner) {
      const item = { key, orderId, action, shortId, ownerId: touch.owner }
      if (!keep({ ...item, params, ts, touchedAt })) leaveNotice(item, '', 'unsaved')
    }
    return 'stale'
  }
  // Sin lectura (sin señal y con el token vencido, p. ej.), el dueño es quien tocó: el que ya estaba resuelto. Sin
  // ninguno de los dos no hay a nombre de quién encolar.
  const owner = signer?.ownerId ?? touch.owner
  if (owner && !touch.owner) {
    saveBeforeSending({ key, orderId, action, shortId, ownerId: owner, params, ts, touchedAt })
  }
  /** La sesión cambió mientras tanto: quien llama no pinta nada del pedido de quien tocó. */
  const stale = () => sessionEpoch() !== epoch
  // Leer la sesión pudo tardar, y mientras tanto siguió con el pedido, aunque lo que tocó esté aún en la cola: este
  // «soltar» no salió, y ya no sale.
  if (
    action === 'release' &&
    (isFollowedInFlight({ orderId, ts }) ||
      isObsolete({ action, orderId, ts, touchedAt, ownerId: owner ?? undefined }))
  ) {
    throw new Error('Siguió con el pedido antes de que saliera el «soltar»')
  }
  try {
    await apiWithToken(signer?.token ?? null).post(
      `/driver/orders/${orderId}/transition`,
      requestBody(action, params),
      key,
    )
    settle({ key, orderId, action, ts, ownerId: owner })
    if (CLOSES_ORDER.has(action)) retire(key)
    return stale() ? 'stale' : 'ok'
  } catch (err) {
    // Esta pestaña se congeló con la petición en el aire, y otra ya registró la copia guardada: está hecha.
    if (isDirectDone(key)) {
      retire(key)
      return stale() ? 'stale' : 'ok'
    }
    const closes = CLOSES_ORDER.has(action)
    // Un fallo pasajero no es un rechazo. Si cierra el pedido, o si la sesión cambió (nadie va a ver ese error), sigue
    // abajo y se encola como un corte de red.
    let rejected = err instanceof ApiError && !(isUndecided(err) && (closes || stale()))
    let reason = rejectionText(err)
    let atDoor = false
    // Puede que ya estuviera hecho (otro teléfono, o un envío anterior que sí entró): se pregunta antes de decir que no se
    // registró, igual que la cola. Si no se puede preguntar, sigue pendiente. Con la época de AHORA: aunque ya haya otra
    // cuenta, se lee con el token de quien tocó y no se le enseña nada a nadie.
    if (rejected && closes && owner) {
      const asked = { key, orderId, action, params, ts, ownerId: owner }
      const after = await afterRejection(asked, signer?.token ?? null, sessionEpoch(), {
        keep: () => true,
      })
      if (after.outcome === 'done') {
        settle(asked)
        retire(key)
        return stale() ? 'stale' : 'ok'
      }
      if (after.outcome === 'discard') {
        reason = after.detail ?? reason
        atDoor = after.atDoor
      } else rejected = false
    }
    if (rejected) {
      // Una entrega que el servidor niega no puede quedar sin rastro: es dinero cobrado (o no) en la puerta. Queda el
      // mismo aviso que al negarse un reenvío de la cola (D-004), de quien tocó (D-005) y ANTES de retirar la copia: la
      // pantalla que la envió puede no estar ya. Un «soltar» no: al volver ve el pedido como está.
      if (closes && owner) {
        leaveNotice({ key, orderId, action, shortId, ownerId: owner }, reason, atDoor && 'atDoor')
        if (err instanceof Error) noticed.add(err)
        remove(key)
      }
      // Con otra cuenta dentro, tampoco el error: su texto puede llevar importes del pedido de quien tocó.
      if (stale()) return 'stale'
      throw err
    }
    if (NEVER_QUEUED.has(action) || !owner) {
      if (stale()) return 'stale'
      // Sin sesión no hay a nombre de quién encolar. Lo que cierra el pedido ya se guardó al tocarlo: se queda sin dueño
      // hasta que el servidor diga de quién es (`resolveLegacy`).
      if (closes && isHeld(key)) return 'queued'
      throw err
    }
    const item = { key, orderId, action, shortId, ownerId: owner }
    // Mientras esto fallaba, siguió con el pedido (o lo soltó): guardarla la enviaría tarde. Falló, y así se dice.
    if (isOvertaken({ ...item, ts, touchedAt })) {
      if (stale()) return 'stale'
      throw err
    }
    if (!keep({ ...item, params, ts, touchedAt })) {
      leaveNotice(item, '', 'unsaved')
      if (stale()) return 'stale'
      if (closes && err instanceof Error) noticed.add(err)
      throw err
    }
    // La hoja se cierra igual que si hubiera salido: hay que decirle que aún lleva el pedido, o que lo que cobró no está
    // confirmado. Si al tocar no cupo y ahora sí, sustituye al «no se pudo guardar».
    leaveNotice(item, '', 'pending')
    if (closes) updateQueued(key, { noticed: true })
    return stale() ? 'stale' : 'queued'
  }
}

let flushing = false

/** Fallos pasajeros que se aguantan antes de avisar: con el sondeo de 15 s, algo más de un minuto. */
const FAILURES_BEFORE_NOTICE = 5
/** Si la caída sigue y cerraron el aviso, vuelve cada tantos fallos: unos diez minutos. */
const FAILURES_BETWEEN_NOTICES = 40

/** El servidor no ha juzgado la acción: se queda en la cola, y si ya van varios fallos se avisa. */
function keepAfterFailure(item: QueuedTransition): void {
  const fails = (item.fails ?? 0) + 1
  updateQueued(item.key, { fails })
  if (fails < FAILURES_BEFORE_NOTICE) return
  const again = fails % FAILURES_BETWEEN_NOTICES === 0
  // Lo que frena puede ser un paso anterior (recoger): se avisa del cierre que espera detrás.
  for (const other of peekAll()) {
    if (other.ownerId !== item.ownerId || other.orderId !== item.orderId) continue
    if (!CLOSES_ORDER.has(other.action) || (other.noticed && !again)) continue
    leaveNotice(other, '', 'pending')
    updateQueued(other.key, { noticed: true })
  }
}

/**
 * Contestaron, pero nadie juzgó la acción: sesión por renovar, demasiadas peticiones, caída, o un error que no viene de
 * la API (`ApiHttpError`, con cualquier estado: el 404 del enrutador mientras se despliega no dice nada del pedido).
 */
export function isUndecided(err: unknown): boolean {
  if (err instanceof ApiHttpError) return true
  if (!(err instanceof ApiError)) return false
  const { status } = err
  return status === 401 || status === 408 || status === 429 || status >= 500
}

function rejectionText(err: unknown): string {
  return err instanceof ApiError ? (err.problem.detail ?? err.message) : String(err)
}

type AfterRejection =
  | { outcome: 'done' | 'retry' | 'stop' }
  | { outcome: 'discard'; detail?: string; atDoor: boolean }

/**
 * El servidor negó un reenvío, o es un «soltar» caducado que ya no se envía: ¿cómo está el pedido? Puede que ya lo
 * hubiera registrado, si la primera petición llegó y se perdió la respuesta: la ruta de transición no es idempotente y
 * al segundo envío contesta 409. Se le pregunta antes de decirle al motorizado que no quedó.
 *
 * - `done`: ya está como pedía la acción, o es un «soltar» de un pedido que ya no lleva o ya recogió.
 * - `discard`: no lo está, o no como se pidió, o el pedido ya no es suyo. `detail` sustituye al texto del rechazo si es
 *   más preciso, y `atDoor` dice si es una entrega que se cobra en la puerta.
 * - `retry`: el servidor falló de forma pasajera al preguntarle.
 * - `stop`: no hay red, cambió la sesión o el turno ya es de otra pestaña.
 */
async function afterRejection(
  item: QueuedTransition,
  token: string | null,
  epoch: number,
  turn: Turn,
): Promise<AfterRejection> {
  if (!turn.keep()) return { outcome: 'stop' }
  const discard = (order?: OrderDetailResponse['order'], detail?: string): AfterRejection => ({
    outcome: 'discard',
    detail,
    atDoor: item.action === 'deliver' && isCollectedAtDoor(item.params, order),
  })
  try {
    const { data } = await apiWithToken(token).get<{ data: OrderDetailResponse }>(
      `/driver/orders/${item.orderId}`,
    )
    if (sessionEpoch() !== epoch) return { outcome: 'stop' }
    const result = reconcileWithOrder(item, data)
    if (result.verdict === 'different') return discard(data.order, result.detail)
    if (result.verdict === 'done' || item.action === 'release') return { outcome: 'done' }
    return discard(data.order)
  } catch (err) {
    if (sessionEpoch() !== epoch) return { outcome: 'stop' }
    if (isUndecided(err)) return { outcome: 'retry' }
    if (!(err instanceof ApiError)) return { outcome: 'stop' }
    return item.action === 'release' ? { outcome: 'done' } : discard()
  }
}

/**
 * Reintenta la cola en orden FIFO. Un fallo de red detiene el flush hasta el
 * próximo intento. Un fallo pasajero del servidor (`isUndecided`) NUNCA saca el
 * item de la cola: no es un veredicto. Lo que venga detrás del MISMO pedido
 * espera con él, y si dura se avisa (`keepAfterFailure`). Un rechazo de verdad
 * lo descarta, después de comprobar que no estuviera ya registrado
 * (`afterRejection`).
 *
 * Una ENTREGA (o un «no apareció») descartada no se pierde en silencio: queda
 * apuntada con el texto del servidor (`discarded-deliveries.ts`) y el motorizado
 * ve un aviso hasta que lo cierra. El pedido sigue abierto en el servidor y
 * alguien tiene que saberlo. Un «soltar» que no se hizo avisa igual, solo si el
 * pedido sigue a su cargo.
 *
 * SOLO SE REENVÍA LO DEL DUEÑO DE LA SESIÓN. El JWT decide a nombre de quién
 * sale: lo que encoló A, enviado con B dentro, saldría a nombre de B.
 *
 * - Sin sesión no se envía nada.
 * - Lo de otra cuenta se queda en la cola, sin enviarse ni borrarse, hasta que
 *   esa cuenta vuelva a entrar.
 * - Lo encolado por la versión anterior (sin `ownerId`) no se envía bajo una
 *   cuenta no comprobada (D-006): antes se le pregunta al servidor de quién es
 *   (`resolveLegacy`). Si es de esta cuenta, se adopta y sale por el camino
 *   normal; si ya está hecho, se retira; si no es suyo, se queda intacto.
 * - Si la sesión cambia a media cola (otro `epoch`), se para: lo que falta no sale con la nueva.
 * - Cada envío firma con el token de una lectura de sesión cuyo `user.id` es el `ownerId` del elemento (D-005): si
 *   la lectura devuelve otra cuenta, no se envía.
 *
 * SOLO UNA PESTAÑA A LA VEZ (CAX-D-005, `flush-turn.ts`). Si otra tiene el turno, esta no hace nada: lo que haya quedado
 * sale en el siguiente sondeo.
 */
export async function flushQueue(): Promise<void> {
  if (flushing) return
  const owner = sessionOwner()
  if (owner == null) return
  const epoch = sessionEpoch()
  flushing = true
  try {
    await withFlushTurn((turn) => flushOwned(owner, epoch, turn))
  } finally {
    flushing = false
  }
}

async function flushOwned(owner: string, epoch: number, turn: Turn): Promise<void> {
  await resolveLegacy(owner, epoch, turn)
  // Lo que quedó sin consultar, por lo que sea: lo que venga detrás del mismo pedido espera, para no enviar una entrega
  // antes que su recojo.
  const waiting = new Set(legacyToCheck(owner).map((i) => i.orderId))
  for (const item of peekAll()) {
    if (item.ownerId !== owner || waiting.has(item.orderId)) continue
    // La lleva una espera de esta pestaña, aunque el reloj haya saltado y su apunte parezca vencido.
    if (isHeld(item.key)) {
      waiting.add(item.orderId)
      continue
    }
    if (sessionEpoch() !== epoch) break
    const signer = await readSigner()
    if (signer?.ownerId !== item.ownerId || sessionEpoch() !== epoch || !turn.keep()) break
    // La lista se leyó al empezar: quizá otra pestaña ya la resolvió.
    if (!peekAll().some((i) => i.key === item.key)) continue
    if (isObsolete(item)) {
      retire(item.key)
      continue
    }
    // Algo de este pedido viaja directo en este momento: si se registra, quizá esto ya no valga, o tenga que ir después.
    // Un «soltar» se apunta ANTES de mirar: si a la vez se toca otra cosa en otra pestaña, uno de los dos ve al otro.
    const expired = isExpiredRelease(item)
    const mark = item.action === 'release' && !expired ? `${item.key}:cola` : undefined
    if (mark) startDirect({ key: mark, orderId: item.orderId, action: item.action, ts: item.ts })
    if (isDirectInFlight(item.orderId, mark)) {
      if (mark) endDirect(mark)
      waiting.add(item.orderId)
      continue
    }
    let after: AfterRejection
    let reason = ''
    let sent = false
    try {
      if (expired) after = await afterRejection(item, signer.token, epoch, turn)
      else {
        await apiWithToken(signer.token).post(
          `/driver/orders/${item.orderId}/transition`,
          requestBody(item.action, item.params),
          item.key,
        )
        sent = true
        after = { outcome: 'done' }
      }
    } catch (err) {
      const undecided = isUndecided(err)
      if (!undecided && !(err instanceof ApiError)) break // sigue sin red: reintentar en el próximo intento
      after = undecided
        ? { outcome: 'retry' }
        : await afterRejection(item, signer.token, epoch, turn)
      reason = rejectionText(err)
    } finally {
      if (mark) endDirect(mark)
    }
    if (after.outcome === 'stop') break
    if (after.outcome === 'retry') {
      keepAfterFailure(item)
      waiting.add(item.orderId)
      continue
    }
    // Siguió con el pedido mientras se preguntaba por este «soltar».
    if (!sent && isObsolete(item)) {
      retire(item.key)
      continue
    }
    // El aviso va ANTES de retirarla de la cola, y queda en memoria aunque no se pueda guardar (D-004). Es de quien la
    // encoló, no de quien tenga la sesión cuando llega la respuesta (D-005).
    if (after.outcome === 'discard') {
      leaveNotice(item, after.detail ?? reason, after.atDoor && 'atDoor')
      remove(item.key)
      continue
    }
    // Si ya estaba registrada, también cuenta como hecha. Un «soltar» que no se envió, no.
    if (sent || item.action !== 'release') settle(item)
    retire(item.key)
  }
}

/**
 * LO HEREDADO SIN DUEÑO, RECONCILIADO CON EL SERVIDOR (D-006, R2 de la versión final).
 *
 * Por cada elemento de la versión anterior se pide el detalle del pedido con la lectura que ya usa el motorizado
 * (`GET /driver/orders/:id`): solo el asignado lo obtiene; a los demás les llega 404 o la vista previa de un pedido
 * tomable. Se firma con el token de una lectura de sesión de esta cuenta, y si la sesión cambia mientras se pregunta,
 * se para sin adoptar nada.
 *
 * Un fallo de red corta; uno del servidor deja ese elemento como estaba y sigue con los demás. En los dos casos se
 * vuelve a preguntar en el siguiente vaciado. Lo que se queda (no es suyo, o es suyo pero no se sabe reconciliar) no se
 * vuelve a preguntar ni le avisa a esta cuenta en esta pestaña.
 */
async function resolveLegacy(owner: string, epoch: number, turn: Turn): Promise<void> {
  const unanswered = new Set<string>()
  for (const item of legacyToCheck(owner)) {
    if (unanswered.has(item.orderId)) continue
    if (sessionEpoch() !== epoch) return
    const signer = await readSigner()
    if (signer?.ownerId !== owner || sessionEpoch() !== epoch || !turn.keep()) return
    let detail: OrderDetailResponse
    try {
      const res = await apiWithToken(signer.token).get<{ data: OrderDetailResponse }>(
        `/driver/orders/${item.orderId}`,
      )
      detail = res.data
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
        markLegacyChecked(owner, item.key)
        continue
      }
      unanswered.add(item.orderId)
      if (err instanceof ApiError || err instanceof ApiHttpError) continue
      return
    }
    if (sessionEpoch() !== epoch) return
    const result = reconcileWithOrder(item, detail)
    if (result.verdict === 'different') {
      // El aviso va ANTES de retirarla, como en el vaciado (D-004). El servidor acaba de confirmar que el pedido es suyo.
      leaveNotice(
        { ...item, ownerId: owner, shortId: detail.order.shortId },
        result.detail,
        item.action === 'deliver' && isCollectedAtDoor(item.params, detail.order) && 'atDoor',
      )
      remove(item.key)
    } else if (result.verdict === 'done') remove(item.key)
    else if (result.verdict === 'adopt') {
      adoptLegacy(item.key, owner, detail.order.shortId)
    } else markLegacyChecked(owner, item.key)
  }
}
