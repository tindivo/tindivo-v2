import { savedAccount } from '@tindivo/supabase'
import { lastSeenIn, onAccountChange, signedOutSince } from './session-account'
import { getSupabaseBrowser } from './supabase/client'

/**
 * Lo escrito a medias cuando la sesión se cae sin que nadie la cierre: si el servidor rechaza una renovación, auth-js la
 * borra y se ve igual que una salida. Se quita de la pantalla lo mismo, pero se guarda aquí con su dueño, solo en la
 * memoria de esta pestaña, y vuelve si entra la MISMA cuenta. Se borra si entra otra o si alguien cerró sesión a
 * propósito, en cualquier pestaña (CA-ACC-13).
 */
const guardado = new Map<string, { owner: string; since: number; value: unknown }>()
let soltar: (() => void) | undefined

function revisar(ahora: string | null): void {
  for (const [name, { owner, since }] of guardado) {
    if ((ahora !== null && ahora !== owner) || signedOutSince(since)) guardado.delete(name)
  }
  if (guardado.size > 0) return
  soltar?.()
  soltar = undefined
}

/** `false`: no se guardó, porque entró otra cuenta o la sesión se cerró a propósito. */
export function keepDraft(name: string, owner: string, value: unknown): boolean {
  guardado.set(name, { owner, since: lastSeenIn(), value })
  soltar ??= onAccountChange(revisar)
  revisar(savedAccount(getSupabaseBrowser()))
  return guardado.has(name)
}

export const hasDraft = (name: string): boolean => guardado.has(name)

/** Se entrega una sola vez, y solo a su dueño. */
export function takeDraft<T>(name: string, owner: string | null): T | null {
  revisar(owner)
  const draft = guardado.get(name)
  if (!draft || draft.owner !== owner) return null
  guardado.delete(name)
  revisar(owner)
  return draft.value as T
}
