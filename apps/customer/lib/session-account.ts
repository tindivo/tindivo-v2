'use client'

import { savedAccount } from '@tindivo/supabase'
import { useState, useSyncExternalStore } from 'react'
import { getSupabaseBrowser } from '@/lib/supabase/client'

/**
 * De quién es la sesión de este navegador, viva (CA-ACC-13). Es una sola para todas las pestañas, y nadie avisa a las
 * demás cuando cambia: entrar con Google pasa por el servidor, que escribe las cookies sin que auth-js se entere en
 * ninguna. Por eso, además de los eventos de auth-js, se mira cada segundo y al volver a la pestaña.
 */
const CADA_MS = 1000
/** Otra pestaña puede estar escribiendo la sesión: que falte se confirma con una segunda lectura. */
const CONFIRMA_MS = 200

let vistaEn = 0

function leer(): string | null {
  const account = savedAccount(getSupabaseBrowser())
  if (account !== null) vistaEn = Date.now()
  return account
}

/** La última vez que esta pestaña vio una sesión en el navegador. */
export const lastSeenIn = (): number => vistaEn

/** Cuándo se cerró sesión a propósito por última vez, para todas las pestañas. Es solo la hora: no dice quién. */
const SALIDA = 'tindivo:salida'

export function markSignedOut(): void {
  try {
    localStorage.setItem(SALIDA, String(Date.now()))
  } catch {
    // Sin almacenamiento, `signedOutSince` tampoco puede leerlo y supone que sí.
  }
}

/** ¿Se cerró sesión a propósito desde entonces? Si no se puede saber, sí: es lo que no guarda nada de nadie. */
export function signedOutSince(since: number): boolean {
  try {
    return Number(localStorage.getItem(SALIDA)) >= since
  } catch {
    return true
  }
}

let vista: string | null = null
let duda: ReturnType<typeof setTimeout> | undefined
let cada: ReturnType<typeof setInterval> | undefined
let soltarAuth: (() => void) | undefined
const oyentes = new Set<(ahora: string | null, antes: string | null) => void>()

function poner(ahora: string | null): void {
  clearTimeout(duda)
  duda = undefined
  if (ahora === vista) return
  const antes = vista
  vista = ahora
  for (const avisar of [...oyentes]) avisar(ahora, antes)
}

function mirar(): void {
  const ahora = leer()
  if (ahora !== null || vista === null) poner(ahora)
  else duda ??= setTimeout(() => poner(leer()), CONFIRMA_MS)
}

/** Avisa cuando la cuenta del navegador pasa a ser otra, o ninguna. Devuelve cómo dejar de escuchar. */
export function onAccountChange(
  avisar: (ahora: string | null, antes: string | null) => void,
): () => void {
  if (oyentes.size === 0) {
    vista = leer()
    cada = setInterval(mirar, CADA_MS)
    document.addEventListener('visibilitychange', mirar)
    window.addEventListener('pageshow', mirar)
    const { data } = getSupabaseBrowser().auth.onAuthStateChange(mirar)
    soltarAuth = () => data.subscription.unsubscribe()
  }
  oyentes.add(avisar)
  return () => {
    oyentes.delete(avisar)
    if (oyentes.size > 0) return
    clearInterval(cada)
    clearTimeout(duda)
    duda = undefined
    soltarAuth?.()
    document.removeEventListener('visibilitychange', mirar)
    window.removeEventListener('pageshow', mirar)
  }
}

/** La cuenta que hay en el navegador. `null`: ninguna. `undefined`: todavía no se lee (servidor e hidratación). */
export function useSavedAccount(): string | null | undefined {
  return useSyncExternalStore<string | null | undefined>(
    onAccountChange,
    () => (oyentes.size === 0 ? leer() : vista),
    () => undefined,
  )
}

/** ¿La sesión sigue siendo de `account`? Lo que contesta el servidor después de que se fue no se enseña. */
export const isStillIn = (account: string | null): boolean => leer() === account

/** ¿Entró otra cuenta que la dueña de lo que se enseña? Va con «Cambiar de cuenta». */
export function useOtherAccountIn(owner: string | null): boolean {
  const now = useSavedAccount()
  return owner !== null && now != null && now !== owner
}

/** ¿Lo que se enseña es de `account` y ya no está dentro? Salió, o entró otra. */
export function useAccountGone(account: string | null): boolean {
  const now = useSavedAccount()
  return account !== null && now !== undefined && now !== account
}

export interface ScreenAccount {
  /** De quién es lo que enseña la pantalla. Va de `key`: con otra cuenta se monta de nuevo y no queda nada de antes. */
  account: string | null | undefined
  now: string | null | undefined
  /** Ya no es la que está dentro, y la pantalla pidió esperar: lo suyo se retira igual. */
  gone: boolean
  /** Con `true`, la pantalla no pasa a la otra cuenta: está guardando algo o tiene un aviso que se tiene que leer. */
  hold: (on: boolean) => void
}

/** La cuenta de una pantalla con datos privados: pasa a la de ahora sola, salvo con `hold`. */
export function useScreenAccount(): ScreenAccount {
  const now = useSavedAccount()
  const [account, setAccount] = useState(now)
  const [held, hold] = useState(false)
  if (now !== account && !(held && account !== undefined)) setAccount(now)
  return { account, now, gone: account !== undefined && now !== account, hold }
}
