import { savedAccount } from '@tindivo/supabase'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * La constancia de que alguien tocó «enviar» una captura de un pedido: quizá ya transfirió. Se anota antes de la primera
 * petición y, mientras valga, no se le vuelve a enseñar a quién pagar. Es la `ProofDoubts` de Android, en la web.
 *
 * Guarda la marca de cada ruta enviada, `<intento>-<ms>` de `attempt-<intento>-<ms>.<ext>`. Así un rechazo solo cuenta si
 * es de la última captura que salió de aquí: el de otro aparato no dice nada de esta ({@link isProofInDoubt}). No se borra
 * cuando el servidor contesta, y por eso una respuesta vieja que llegue tarde no puede volver a enseñar el número.
 *
 * Va en una cookie y no en `localStorage`: la sesión ya vive en cookies, así que quien puede ver el número puede guardar
 * la nota, también con `localStorage` bloqueado o lleno. Es por cuenta y pedido, y la leen todas las pestañas.
 */
const SEGUNDOS = 7 * 24 * 3600
const nombre = (account: string, shortId: string) => `tindivo-captura-${account}-${shortId}`
const nombreEnvio = (account: string, shortId: string) => `tindivo-enviando-${account}-${shortId}`
/** Las que guarda la nota: la cookie tiene tope. Olvidar las más viejas deja la duda, no la quita. */
const MARCAS = 40

/** Lo que el navegador no quiso guardar: vale al menos mientras viva la pestaña. */
const sinGuardar = new Map<string, string>()
const oyentes = new Set<() => void>()

function escribir(clave: string, valor: string, segundos: number): void {
  const segura = window.location.protocol === 'https:' ? '; secure' : ''
  // biome-ignore lint/suspicious/noDocumentCookie: `cookieStore` es asíncrona y no está en todos los celulares.
  document.cookie = `${clave}=${valor}; path=/; max-age=${segundos}; samesite=lax${segura}`
}

function leerCookie(clave: string): string | null {
  const par = document.cookie.split('; ').find((c) => c.startsWith(`${clave}=`))
  return par?.slice(clave.length + 1) || null
}

/** Las marcas de las capturas que se quiso enviar, unidas con puntos, o `null` si no consta ninguna. */
export function readProofNote(account: string | null, shortId: string): string | null {
  if (!account) return null
  const clave = nombre(account, shortId)
  return leerCookie(clave) ?? sinGuardar.get(clave) ?? null
}

export function noteProof(account: string, shortId: string, tag: string): void {
  const clave = nombre(account, shortId)
  const antes = readProofNote(account, shortId)?.split('.') ?? []
  // En el orden en que se enviaron por primera vez: un envío viejo que termina tarde no pasa por delante de otro.
  const nota = (antes.includes(tag) ? antes : [...antes, tag]).slice(-MARCAS).join('.')
  escribir(clave, nota, SEGUNDOS)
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

/**
 * ¿Hay una captura enviada desde aquí sin respuesta? Se pregunta con el pedido esperando el pago; ahí `proofUrl` es la
 * captura que el negocio rechazó. Solo la levanta el rechazo de la última anotada: si después se envió otra foto, aunque
 * saliera con el mismo intento, esa sigue sin respuesta. Manda el orden de la nota, no la hora del celular. Ante
 * cualquier otra cosa se sigue en duda: la salida es «Todavía no pagué».
 */
export function isProofInDoubt(note: string | null, proofUrl: string | null | undefined): boolean {
  if (!note) return false
  const rechazada = proofUrl?.match(/attempt-(\d+-\d+)/)?.[1]
  return !rechazada || note.split('.').at(-1) !== rechazada
}

/**
 * Mientras dura `envio`, lo saben las demás pestañas: una cookie que caduca sola a los pocos segundos y se renueva. Si
 * esta pestaña se cierra a la mitad, deja de constar que envía y queda la duda.
 */
export async function whileSending<T>(
  account: string,
  shortId: string,
  envio: () => Promise<T>,
): Promise<T> {
  const clave = nombreEnvio(account, shortId)
  const latir = () => escribir(clave, '1', 6)
  latir()
  const cada = setInterval(latir, 2000)
  try {
    return await envio()
  } finally {
    clearInterval(cada)
    escribir(clave, '', 0)
  }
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
 * La nota de este pedido, viva, si alguna pestaña está enviando ahora, y la cuenta que abrió la pantalla. La cuenta se fija al montar: si en otra pestaña entra
 * otra persona, esta sigue siendo la pantalla de quien envió la captura.
 */
export function useProofNote(shortId: string): {
  account: string | null
  note: string | null
  sending: boolean
} {
  const [account, setAccount] = useState<string | null>(null)
  useEffect(() => setAccount(savedAccount(getSupabaseBrowser())), [])
  const note = useSyncExternalStore(
    suscribir,
    () => readProofNote(account, shortId),
    () => null,
  )
  const sending = useSyncExternalStore(
    suscribir,
    () => account !== null && leerCookie(nombreEnvio(account, shortId)) !== null,
    () => false,
  )
  return { account, note, sending }
}
