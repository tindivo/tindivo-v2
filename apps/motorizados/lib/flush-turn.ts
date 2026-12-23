'use client'

/**
 * UNA SOLA PESTAÑA VACÍA LA COLA A LA VEZ (CAX-D-005). Todas comparten la cola y la sesión: sin turno, dos enviaban la
 * misma entrega a la vez.
 *
 * El turno es un Web Lock (Chrome 69, Safari 15.4; el push en iPhone ya pide iOS 16.4). El navegador lo suelta solo si
 * la pestaña muere. Lo que no suelta es una pestaña congelada en segundo plano a mitad de un envío, y la que está a la
 * vista se quedaría sin enviar nada: por eso quien tiene el turno lo renueva antes de cada petición (`keep`) y, si deja
 * de hacerlo `LEASE_MS`, otra se lo quita. La congelada, al despertar, ve que ya no es suyo y para.
 *
 * SIN WEB LOCKS el turno es solo esa marca en `localStorage`, que no es atómica: se escribe, se espera a que las demás
 * pestañas la vean y se comprueba. Es peor, pero no deja a nadie sin enviar. Si aun así dos envían lo mismo, el servidor
 * niega el segundo (el pedido ya no está en ese estado) y `reconcileWithOrder` lo da por hecho: no se cobra dos veces.
 */

const LOCK = 'tindivo.drv.flush'
const LEASE_KEY = 'tindivo.drv.flush-turn.v1'
/** Más que lo que tarda la petición más lenta (15 s de plazo), con margen para renovar el token. */
const LEASE_MS = 45_000
/** Lo que se espera a que otra pestaña vea la marca, sin Web Locks. */
const SETTLE_MS = 120

interface Lease {
  id: string
  at: number
}

export interface Turn {
  /** Renueva el turno. `false`: ya lo tiene otra pestaña, y hay que parar sin enviar nada más. */
  keep: () => boolean
}

function readLease(): Lease | null {
  try {
    return JSON.parse(localStorage.getItem(LEASE_KEY) ?? 'null') as Lease | null
  } catch {
    return null
  }
}

function writeLease(id: string): boolean {
  try {
    localStorage.setItem(LEASE_KEY, JSON.stringify({ id, at: Date.now() } satisfies Lease))
    return true
  } catch {
    return false
  }
}

/** En valor absoluto: si el reloj del teléfono se atrasó, la marca queda en el futuro y no caducaría. */
function isLive(lease: Lease | null): lease is Lease {
  return lease !== null && Math.abs(Date.now() - lease.at) < LEASE_MS
}

async function run(id: string, work: (turn: Turn) => Promise<void>): Promise<void> {
  let written = writeLease(id)
  const keep = () => {
    const lease = readLease()
    if (lease?.id !== id && (written || isLive(lease))) return false
    written = writeLease(id)
    return true
  }
  try {
    await work({ keep })
  } finally {
    if (readLease()?.id === id) localStorage.removeItem(LEASE_KEY)
  }
}

async function runWithLeaseOnly(id: string, work: (turn: Turn) => Promise<void>): Promise<void> {
  if (isLive(readLease())) return
  writeLease(id)
  await new Promise((r) => setTimeout(r, SETTLE_MS))
  const lease = readLease()
  if (lease?.id !== id && isLive(lease)) return
  await run(id, work)
}

/** Hace `work` si esta pestaña consigue el turno; si lo tiene otra, no hace nada: lo está haciendo ella. */
export async function withFlushTurn(work: (turn: Turn) => Promise<void>): Promise<void> {
  const id = crypto.randomUUID()
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks) return runWithLeaseOnly(id, work)

  let mine = false
  const start = () => {
    mine = true
    return run(id, work)
  }
  try {
    await locks.request(LOCK, { ifAvailable: true }, (lock) => (lock ? start() : undefined))
    if (mine) return
    const lease = readLease()
    if (lease && !isLive(lease)) await locks.request(LOCK, { steal: true }, start)
  } catch (err) {
    // `AbortError`: otra pestaña le quitó el turno a esta; `keep` ya la para. Si el navegador se niega a dar el candado
    // (no es que lo tenga otra), se sigue solo con la marca: una entrega no se queda sin enviar por eso.
    if (mine) {
      if ((err as { name?: string } | null)?.name !== 'AbortError') throw err
    } else await runWithLeaseOnly(id, work)
  }
}
