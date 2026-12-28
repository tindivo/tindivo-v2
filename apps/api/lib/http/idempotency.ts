import { createLogger } from '@tindivo/backend/shared'
import { DomainError } from '@tindivo/core'
import type { TypedSupabaseClient } from '@tindivo/supabase'
import { ZodError } from 'zod'
import { UUID_RE } from './uuid'

const logger = createLogger({ module: 'idempotency' })

export interface IdempotentResult {
  status: number
  body: unknown
  replayed: boolean
}

/** Las claves de creación son UUID (la columna lo es): se rechaza antes de tocar la base. */
export function isIdempotencyKey(value: string): boolean {
  return UUID_RE.test(value)
}

export type CreationScope = 'create_order' | 'create_courier_order'
/** El pedido manual tiene su propia función para crear (0311): aquí solo se lee. */
type ReadableScope = CreationScope | 'create_manual_order'

/**
 * Replay temprano de una CREACIÓN (restaurantes / Entregas), aislado por usuario:
 * la clave de A nunca devuelve nada a B (H-4). Úsalo ANTES de los guards que
 * dependen del estado actual (teléfono, tope de contraentrega, pausa, horario):
 * un reintento de un pedido ya creado debe ver su respuesta original aunque el
 * estado haya cambiado entre medio.
 *
 *  · `null`      → no hay clave guardada para este usuario: sigue el flujo normal.
 *  · `{ conflict: true }` → la clave existe con OTRO payload.
 *  · `{ body }`  → la respuesta original (`{ data }`), tal como se devolvió al crear.
 */
export async function findStoredCreation(
  supabase: TypedSupabaseClient,
  args: { userId: string; scope: CreationScope; key: string; requestHash: string },
): Promise<{ body: { data: unknown } } | { conflict: true } | { inFlight: true } | null> {
  const row = await readCreationRecord(supabase, args)
  if (!row) return null
  if (row.requestHash !== args.requestHash) return { conflict: true }
  if (row.state === 'completed') return { body: { data: row.response } }
  // `reserved`: la API anterior la reclamó y no guardó la respuesta. No hay forma
  // de saber si el pedido llegó a crearse (la antigüedad no prueba abandono: si
  // se creó y ya terminó o se canceló, los guards de activos dejarían crear
  // otro), y la tabla vieja no guarda a qué pedido corresponde. Sin una
  // asociación verificable se conserva el 409 hasta que la fila venza (24 h),
  // que es lo que ya hacía la API anterior.
  return { inFlight: true }
}

/** Lo que hay guardado para una clave de creación de UN usuario (ya descartadas las vencidas). */
export type CreationRecord = {
  requestHash: string
  /** Id del recurso creado, si la fila nueva lo tiene (`creation_idempotency.resource_id`). */
  resourceId: string | null
} & (
  | {
      state: 'completed'
      response: unknown
      /** Solo la tabla legada: `completed` también se guarda con un handler que respondió error. */
      responseStatus?: number | null
    }
  // Solo la tabla legada: la API anterior reclamó la clave y no guardó el resultado.
  | { state: 'reserved' }
)

/**
 * La lectura del registro de claves falló (no es «no hay clave»): no se sabe si la
 * creación existe. Quien la recibe no debe tomar la incertidumbre como permiso para
 * crear ni como prueba de que no se creó nada. El error original va en `cause`.
 */
export class CreationRecordReadError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('No se pudo leer el registro de la clave de creación', options)
    this.name = 'CreationRecordReadError'
  }
}

/**
 * Lectura común de la clave de una creación, aislada por usuario (H-4): la tabla
 * nueva `creation_idempotency` y, por compatibilidad de despliegue, la legada
 * `idempotency_keys`. Una fila vencida y sin purgar no existe. No decide nada
 * sobre el payload: eso lo hace cada llamador. Si CUALQUIERA de las dos consultas
 * falla, lanza `CreationRecordReadError`: devolver `null` afirmaría «no hay clave»
 * sin haberlo comprobado.
 */
export async function readCreationRecord(
  supabase: TypedSupabaseClient,
  args: { userId: string; scope: ReadableScope; key: string },
): Promise<CreationRecord | null> {
  const { data, error } = await supabase
    .from('creation_idempotency')
    .select('request_hash,response,resource_id,expires_at')
    .eq('user_id', args.userId)
    .eq('scope', args.scope)
    .eq('key', args.key)
    .maybeSingle()
  if (error) throw new CreationRecordReadError({ cause: error })
  // Una fila vencida y sin purgar ya no vale (la RPC la descarta igual).
  if (data && Date.parse(data.expires_at) > Date.now()) {
    return {
      state: 'completed',
      requestHash: data.request_hash,
      response: data.response,
      resourceId: data.resource_id,
    }
  }

  // Compatibilidad de despliegue: una creación hecha por la API ANTERIOR solo
  // dejó su clave en `idempotency_keys`. Sin mirar allí, el primer reintento
  // tras el despliegue duplicaría el pedido. Siempre filtrado por usuario.
  const { data: legacy, error: legacyError } = await supabase
    .from('idempotency_keys')
    .select('status,request_hash,response_body,response_status,expires_at')
    .eq('key', args.key)
    .eq('scope', args.scope)
    .eq('user_id', args.userId)
    .maybeSingle()
  if (legacyError) throw new CreationRecordReadError({ cause: legacyError })
  if (!legacy || Date.parse(legacy.expires_at) <= Date.now()) return null
  if (legacy.status === 'completed') {
    return {
      state: 'completed',
      requestHash: legacy.request_hash,
      response: (legacy.response_body as { data?: unknown } | null)?.data ?? null,
      responseStatus: legacy.response_status,
      resourceId: null,
    }
  }
  return { state: 'reserved', requestHash: legacy.request_hash, resourceId: null }
}

/**
 * Crea el pedido y registra su clave EN LA MISMA TRANSACCIÓN
 * (`create_order_idempotently`, 0251). No hay estado «reservado» que pueda
 * quedar colgado si el proceso cae: o están el pedido y su clave, o ninguno.
 * Devuelve el error de PostgREST tal cual para que la ruta conserve su propia
 * traducción de errores (`IK409` = misma clave con otro payload).
 */
export async function createIdempotently(
  supabase: TypedSupabaseClient,
  args: {
    userId: string
    scope: CreationScope
    key: string
    requestHash: string
    args: Record<string, unknown>
  },
): Promise<{
  data: { replayed: boolean; data: unknown } | null
  error: { code: string; message: string; details?: string } | null
}> {
  const { data, error } = await supabase.rpc('create_order_idempotently', {
    p_user_id: args.userId,
    p_scope: args.scope,
    p_key: args.key,
    p_request_hash: args.requestHash,
    p_args: args.args as never,
  })
  if (error) return { data: null, error }
  return { data: data as { replayed: boolean; data: unknown }, error: null }
}

interface ManualOrderResult {
  replayed: boolean
  data: unknown
  /** `total` es una cadena decimal, con el envío incluido: lo que la cajera le cobra al cliente. */
  previous?: { shortId: string; total: string }[]
}

/**
 * Igual que `createIdempotently`, para el pedido manual de la cajera
 * (`create_manual_order_idempotently`, 0311). El dueño es siempre el usuario de la sesión.
 * Con `previous` NO se creó nada: esos pedidos recientes del mismo cliente, los más parecidos primero, los hizo la API
 * anterior, sin guardar su clave, y este envío puede ser su reintento (CAX-B-006). En `args` van también `p_session_id` y
 * `p_previous_notice`, con los que la base decide si este envío confirma ese aviso (CAX-A-006).
 */
export async function createManualOrderIdempotently(
  supabase: TypedSupabaseClient,
  args: {
    businessUserId: string
    key: string
    requestHash: string
    args: Record<string, unknown>
  },
): Promise<{
  data: ManualOrderResult | null
  error: { code: string; message: string } | null
}> {
  const { data, error } = await supabase.rpc('create_manual_order_idempotently', {
    p_business_user_id: args.businessUserId,
    p_key: args.key,
    p_request_hash: args.requestHash,
    p_args: args.args as never,
  })
  if (error) return { data: null, error }
  return {
    data: data as unknown as ManualOrderResult,
    error: null,
  }
}

/**
 * ¿El error es un rechazo determinista en el que NADA se guardó? Una RPC que lanza hace rollback,
 * así que P0001, P0002, 42501, 22P02 y 23xxx dejan la base como estaba y repetir la clave es
 * seguro. Un fallo de red, un timeout o un error desconocido puede venir de una escritura que sí
 * se confirmó y cuya respuesta se perdió: ahí la reserva se conserva (repetir duplicaría).
 */
export function isDeterministicRejection(err: unknown): boolean {
  if (err instanceof DomainError || err instanceof ZodError) return true
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code: unknown }).code)
      : ''
  return /^(P0001|P0002|42501|22P02|23\d{3})$/.test(code)
}

/**
 * Idempotencia estilo Stripe del wrapper LEGADO (fraude, incidentes, traspasos;
 * la creación de pedidos usa `createIdempotently`). Reclama la clave con un
 * INSERT atómico (ON CONFLICT DO NOTHING vía upsert ignoreDuplicates). Si la
 * reclama, ejecuta la operación y guarda la respuesta. Si ya existía: reproduce
 * la respuesta almacenada, o rechaza si el payload difiere / sigue en vuelo.
 * La respuesta almacenada solo se reproduce al MISMO usuario (H-4).
 */
export async function withIdempotency(
  supabase: TypedSupabaseClient,
  args: { key: string; scope: string; userId: string; requestHash: string },
  handler: () => Promise<{ status: number; body: unknown }>,
): Promise<IdempotentResult> {
  const { key, scope, userId, requestHash } = args

  const { data: claimed, error: claimError } = await supabase
    .from('idempotency_keys')
    .upsert(
      { key, scope, user_id: userId, request_hash: requestHash, status: 'reserved' },
      { onConflict: 'key,scope', ignoreDuplicates: true },
    )
    .select('key')
  if (claimError) throw new Error(claimError.message)

  if (claimed && claimed.length > 0) {
    let result: { status: number; body: unknown }
    try {
      result = await handler()
    } catch (err) {
      // Solo un rechazo determinista libera la reserva (M3): el reintento con la misma clave
      // continúa en vez de recibir 409 durante 24 h. Ante un error incierto la escritura pudo
      // confirmarse y repetirla duplicaría (p. ej. un reclamo de cobertura): se conserva.
      if (!isDeterministicRejection(err)) throw err
      const { error: releaseError } = await supabase
        .from('idempotency_keys')
        .delete()
        .eq('key', key)
        .eq('scope', scope)
        .eq('user_id', userId)
        .eq('status', 'reserved')
      if (releaseError) {
        logger.error('idempotency_release_failed', { scope, failure: releaseError })
      }
      throw err
    }
    const completion = {
      status: 'completed' as const,
      response_status: result.status,
      response_body: result.body as never,
    }
    const complete = () =>
      supabase.from('idempotency_keys').update(completion).eq('key', key).eq('scope', scope)
    let { error: completeError } = await complete()
    if (completeError) ({ error: completeError } = await complete())
    // La operación ya ocurrió: no se la oculta al cliente; se deja rastro y la reserva vence sola.
    if (completeError) {
      logger.error('idempotency_complete_failed', { scope, failure: completeError })
    }
    return { status: result.status, body: result.body, replayed: false }
  }

  const { data: existing } = await supabase
    .from('idempotency_keys')
    .select('status,request_hash,response_status,response_body')
    .eq('key', key)
    .eq('scope', scope)
    .eq('user_id', userId)
    .maybeSingle()
  if (!existing) {
    throw new DomainError('Conflicto de idempotencia', 'idempotency_conflict')
  }
  if (existing.request_hash !== requestHash) {
    throw new DomainError(
      'Idempotency-Key reutilizada con un payload distinto',
      'idempotency_conflict',
    )
  }
  if (existing.status !== 'completed') {
    throw new DomainError('Solicitud idéntica en proceso; reintenta en un momento', 'conflict')
  }
  return { status: existing.response_status ?? 200, body: existing.response_body, replayed: true }
}
