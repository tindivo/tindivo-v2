import { savedAccount } from '@tindivo/supabase'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * La constancia de que alguien tocó «enviar» una captura de un pedido: quizá ya transfirió. Se anota antes de la primera
 * petición y, mientras valga, no se le vuelve a enseñar a quién pagar. Es la `ProofDoubts` de Android, en la web.
 *
 * Guarda el `proofAttempt` que había ANTES de enviarla. Por eso no se borra cuando el servidor contesta: si el negocio la
 * rechaza, el pedido vuelve con un intento más y la nota ya no vale ({@link isProofInDoubt}). Y como no se borra, una
 * respuesta vieja que llegue tarde tampoco puede volver a enseñar el número.
 *
 * Va en una cookie y no en `localStorage`: la sesión ya vive en cookies, así que quien puede ver el número puede guardar
 * la nota, también con `localStorage` bloqueado o lleno. Es por cuenta y pedido, y la leen todas las pestañas.
 */
const SEGUNDOS = 7 * 24 * 3600
const nombre = (account: string, shortId: string) => `tindivo-captura-${account}-${shortId}`

/** Lo que el navegador no quiso guardar: vale al menos mientras viva la pestaña. */
const sinGuardar = new Map<string, number>()
const oyentes = new Set<() => void>()

function escribir(clave: string, valor: string, segundos: number): void {
  const segura = window.location.protocol === 'https:' ? '; secure' : ''
  // biome-ignore lint/suspicious/noDocumentCookie: `cookieStore` es asíncrona y no está en todos los celulares.
  document.cookie = `${clave}=${valor}; path=/; max-age=${segundos}; samesite=lax${segura}`
}

function leerCookie(clave: string): number | null {
  const par = document.cookie.split('; ').find((c) => c.startsWith(`${clave}=`))
  return par ? Number.parseInt(par.slice(clave.length + 1), 10) || 0 : null
}

/** Los intentos que había antes de la última captura que se quiso enviar, o `null` si no consta ninguna. */
export function readProofNote(account: string | null, shortId: string): number | null {
  if (!account) return null
  const clave = nombre(account, shortId)
  return leerCookie(clave) ?? sinGuardar.get(clave) ?? null
}

export function noteProof(account: string, shortId: string, attempt: number): void {
  const clave = nombre(account, shortId)
  // Un envío viejo que termina tarde no puede bajar la nota de otro posterior.
  const nota = Math.max(attempt, readProofNote(account, shortId) ?? 0)
  escribir(clave, String(nota), SEGUNDOS)
  if (leerCookie(clave) === nota) sinGuardar.delete(clave)
  else sinGuardar.set(clave, nota)
  for (const avisar of oyentes) avisar()
}

/** «Todavía no pagué». */
export function forgetProof(account: string, shortId: string): void {
  const clave = nombre(account, shortId)
  escribir(clave, '', 0)
  sinGuardar.delete(clave)
  for (const avisar of oyentes) avisar()
}

/** ¿La captura anotada sigue sin respuesta? Con más intentos que la nota, el servidor la recibió y la rechazaron. */
export function isProofInDoubt(note: number | null, proofAttempt: number): boolean {
  return note !== null && note >= proofAttempt
}

/** Una cookie no avisa a las demás pestañas: se mira al volver a esta y cada segundo. */
function suscribir(avisar: () => void): () => void {
  oyentes.add(avisar)
  const cada = setInterval(avisar, 1000)
  document.addEventListener('visibilitychange', avisar)
  return () => {
    oyentes.delete(avisar)
    clearInterval(cada)
    document.removeEventListener('visibilitychange', avisar)
  }
}

/**
 * La nota de este pedido, viva, y la cuenta que abrió la pantalla. La cuenta se fija al montar: si en otra pestaña entra
 * otra persona, esta sigue siendo la pantalla de quien envió la captura.
 */
export function useProofNote(shortId: string): { account: string | null; note: number | null } {
  const [account, setAccount] = useState<string | null>(null)
  useEffect(() => setAccount(savedAccount(getSupabaseBrowser())), [])
  const note = useSyncExternalStore(
    suscribir,
    () => readProofNote(account, shortId),
    () => null,
  )
  return { account, note }
}
