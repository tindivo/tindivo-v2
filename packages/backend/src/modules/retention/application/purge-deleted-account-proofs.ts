import type { Logger } from '../../../shared'
import {
  type DueCursor,
  type ProofObject,
  type ProofStorage,
  PurgeAbortedError,
  type RetentionRepository,
} from './ports'

/** Cuentas que la base entrega por consulta (su tope, `list_proof_purge_due`). */
const ACCOUNTS_PER_BATCH = 100
/** Archivos por llamada a Storage. */
const OBJECTS_PER_REMOVE = 100
/**
 * Presupuesto por corrida: unas 1000 cuentas. La lista avanza por cursor estable, así que una cuenta
 * que siempre falla no tapa a las de atrás; lo que sobre sigue vencido para mañana. Una en espera ya
 * sin nada que borrar no gasta: vuelve cada noche, y mil así taparían a todas las demás (0317).
 */
const MAX_ACCOUNTS = 1000

export interface PurgeSummary {
  /** Cuentas cuya purga terminó en esta corrida. */
  accounts: number
  /** Archivos borrados de Storage. */
  objects: number
  /** Filas a las que se les quitó una referencia (pedidos y reportes). */
  rows: number
  /** Cuentas que conservan el comprobante de un pedido con dinero abierto (0317). No es un fallo. */
  waiting: number
  /** Cuentas que fallaron y se reintentan en la próxima corrida. */
  failed: number
}

export interface PurgeDeps {
  retention: RetentionRepository
  storage: ProofStorage
  logger: Logger
}

function groupByBucket(objects: ProofObject[]): Map<string, string[]> {
  const byBucket = new Map<string, string[]>()
  for (const { bucket, path } of objects) {
    const paths = byBucket.get(bucket) ?? []
    paths.push(path)
    byBucket.set(bucket, paths)
  }
  return byBucket
}

/**
 * D-44, comprobantes a los 90 días: para cada cuenta borrada vencida, borra sus archivos por
 * la API de Storage y, solo si ninguno falló, quita las referencias (`finishPurge`). Una
 * cuenta que falla se registra y no frena a las demás; sigue vencida y se reintenta mañana.
 * El log nunca lleva ids, rutas ni mensajes de error: solo el tipo de error.
 */
export async function purgeDeletedAccountProofs(deps: PurgeDeps): Promise<PurgeSummary> {
  const { retention, storage, logger } = deps
  const summary: PurgeSummary = { accounts: 0, objects: 0, rows: 0, waiting: 0, failed: 0 }
  let cursor: DueCursor | undefined
  let spent = 0

  while (spent < MAX_ACCOUNTS) {
    const due = await retention.listDueAccounts(ACCOUNTS_PER_BATCH, cursor)
    const last = due.at(-1)
    if (!last) break
    cursor = last

    for (const { userId } of due) {
      try {
        // Antes de tocar Storage: una cuenta que la base no va a cerrar no pierde ningún archivo.
        const verdict = await retention.precheck(userId)
        if (verdict !== 'ok') throw new PurgeAbortedError(verdict)
        const objects = await retention.listProofObjects(userId)
        for (const [bucket, paths] of groupByBucket(objects)) {
          for (let i = 0; i < paths.length; i += OBJECTS_PER_REMOVE) {
            await storage.remove(bucket, paths.slice(i, i + OBJECTS_PER_REMOVE))
          }
        }
        const outcome = await retention.finishPurge(userId)
        if (outcome.status === 'waiting') summary.waiting += 1
        else summary.accounts += 1
        if (outcome.status !== 'waiting' || objects.length > 0) spent += 1
        summary.objects += objects.length
        summary.rows += outcome.orders + outcome.reports
      } catch (error) {
        summary.failed += 1
        spent += 1
        if (error instanceof PurgeAbortedError) {
          // La base se negó por una razón de negocio: la cuenta queda pendiente. Solo viaja la razón (campo `abort`: `reason` lo describe el logger como un fallo).
          logger.warn('proof_purge_account_aborted', { abort: error.reason })
        } else {
          logger.error('proof_purge_account_failed', { error })
        }
      }
    }
    if (due.length < ACCOUNTS_PER_BATCH) break
  }

  logger.info('proof_purge_done', { ...summary })
  return summary
}
