'use client'

import { ApiError } from '@tindivo/api-client'
import { getInstallId } from '@tindivo/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, apiWithToken } from '@/lib/api'
import { inPushTurn, type PushAccount, readPushAccount, tokenOf } from '@/lib/push-account'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { captureTouch, signerForTouch } from '@/lib/transitions'

export type PushStatus = 'unsupported' | 'default' | 'granted' | 'denied' | 'subscribed'

/**
 * Causa específica de un fallo al suscribir. La UI mapea cada `reason` a un
 * mensaje accionable. Mantener este union actualizado con cualquier nuevo
 * punto de fallo.
 */
export type SubscribeFailReason =
  | 'no-vapid'
  | 'no-session'
  | 'no-permission'
  | 'incomplete-keys'
  | `subscribe-throw:${string}`
  | `api-error:${string}:${number}`
  | `error:${string}`

export type SubscribeResult = { ok: true } | { ok: false; reason: SubscribeFailReason }

/**
 * Un dispositivo suscrito del motorizado, tal y como lo cuenta el servidor.
 *
 * NO LLEVA EL `endpoint`, y no es un olvido: es una credencial de entrega y no
 * pinta nada en el navegador. Para revocar basta el `id`, que no sirve para
 * nada fuera de `DELETE /push/subscriptions`.
 */
export interface PushDevice {
  id: string
  platform: 'apple' | 'android' | 'windows' | 'otro'
  /** El `user_agent` crudo. Etiqueta, no identidad: dos Android comparten uno. */
  label: string | null
  createdAt: string
  /** Último aviso ENTREGADO, no último uso. Ver el comentario de `devices`. */
  lastNotifiedAt: string | null
  /** El que está mirando esta pantalla ahora mismo. */
  current: boolean
}

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? ''
const AUTO_HEAL_MIN_INTERVAL_MS = 60_000
// Recordamos el último endpoint enviado al backend para detectar rotaciones
// silenciosas. Chrome casi nunca dispara `pushsubscriptionchange`, así que
// comparar el endpoint actual contra el último enviado es la única forma
// fiable de darse cuenta de que rotó.
const LAST_SENT_ENDPOINT_KEY = 'tindivo:push:last-sent-endpoint'

function rememberSentEndpoint(endpoint: string): void {
  try {
    window.localStorage.setItem(LAST_SENT_ENDPOINT_KEY, endpoint)
  } catch {
    // Modo privado o storage lleno — ignorar; se reenviará al próximo tick.
  }
}

function recallSentEndpoint(): string | null {
  try {
    return window.localStorage.getItem(LAST_SENT_ENDPOINT_KEY)
  } catch {
    return null
  }
}

function forgetSentEndpoint(): void {
  try {
    window.localStorage.removeItem(LAST_SENT_ENDPOINT_KEY)
  } catch {
    // ignore
  }
}

/**
 * Indica si hay sesión Supabase activa. Es el guard antes de cualquier fetch a
 * un endpoint protegido: sin sesión devuelven 401 y el ApiClient ensucia la
 * consola al intentar parsear una respuesta que no es JSON.
 *
 * `getSession()` resuelve desde memoria/cookies sin hit de red, así que
 * llamarlo en cada `checkStatus` es despreciable.
 */
async function hasActiveSession(): Promise<boolean> {
  const { data } = await getSupabaseBrowser().auth.getSession()
  return Boolean(data.session)
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  const output = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i)
  return output
}

/**
 * Gestiona la suscripción a Web Push del motorizado.
 *
 * Fuente de verdad: `pushManager.getSubscription()`. Tras cualquier operación
 * se revalida contra PushManager para que la UI refleje el estado real y no lo
 * que creemos haber hecho.
 *
 * Auto-heal silencioso: si el navegador rota el endpoint o revoca la
 * suscripción, `checkStatus` ve `permission=granted` con `sub=null` y
 * re-suscribe sin pedir permiso (ya está concedido).
 *
 * Re-sync por tres vías: `visibilitychange`, mensaje del service worker
 * (`push-subscription-changed`) y polling de 60s.
 */
export function usePushSubscription() {
  const [status, setStatus] = useState<PushStatus>('default')
  const [loading, setLoading] = useState(false)
  const lastAutoHealAtRef = useRef<number>(0)
  const autoHealInFlightRef = useRef<boolean>(false)

  const subscribeInternal = useCallback(async (who: PushAccount): Promise<SubscribeResult> => {
    if (!VAPID_PUBLIC_KEY) {
      console.error('[push] NEXT_PUBLIC_VAPID_PUBLIC_KEY no configurada')
      return { ok: false, reason: 'no-vapid' }
    }
    const reg = await navigator.serviceWorker.ready
    return inPushTurn(async (): Promise<SubscribeResult> => {
      const token = await tokenOf(who)
      if (!token) return { ok: false, reason: 'no-session' }
      let sub = await reg.pushManager.getSubscription()
      if (!sub) {
        try {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
          })
        } catch (err) {
          const name = err instanceof Error ? err.name : 'Unknown'
          return { ok: false, reason: `subscribe-throw:${name}` }
        }
      }

      const json = sub.toJSON()
      if (!json.keys?.p256dh || !json.keys?.auth) {
        return { ok: false, reason: 'incomplete-keys' }
      }
      // Otra vez: registrar en el navegador puede tardar.
      const signer = await tokenOf(who)
      if (!signer) return { ok: false, reason: 'no-session' }
      try {
        await apiWithToken(signer).post<void>('/push/subscriptions', {
          endpoint: sub.endpoint,
          keys: {
            p256dh: json.keys.p256dh,
            auth: json.keys.auth,
          },
          userAgent: navigator.userAgent.slice(0, 300),
          // La identidad del dispositivo para la limpieza de zombis del servidor.
          // El `userAgent` de arriba no sirve: entre dos Android es el mismo. Ver
          // `getInstallId` en @tindivo/ui.
          installId: getInstallId(),
        })
      } catch (err) {
        if (err instanceof ApiError) {
          return { ok: false, reason: `api-error:${err.problem.code}:${err.status}` }
        }
        const name = err instanceof Error ? err.name : 'Unknown'
        return { ok: false, reason: `error:${name}` }
      }
      // Recordado con otra cuenta dentro, esa no se volvería a registrar al ver el mismo endpoint.
      if (await tokenOf(who)) rememberSentEndpoint(sub.endpoint)
      return { ok: true }
    })
  }, [])

  const tryAutoHeal = useCallback(
    async (who: PushAccount): Promise<void> => {
      // Debounce: como máximo un intento por minuto. Sin esto, un subscribe que
      // falla de forma estable se convierte en un bucle contra el backend.
      const now = Date.now()
      if (autoHealInFlightRef.current) return
      if (now - lastAutoHealAtRef.current < AUTO_HEAL_MIN_INTERVAL_MS) return
      autoHealInFlightRef.current = true
      lastAutoHealAtRef.current = now
      try {
        await subscribeInternal(who)
      } catch (err) {
        console.warn('[push] auto-heal failed, retrying next cycle', err)
      } finally {
        autoHealInFlightRef.current = false
      }
    },
    [subscribeInternal],
  )

  const checkStatus = useCallback(async (): Promise<PushStatus> => {
    if (typeof window === 'undefined') return 'default'
    if (
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setStatus('unsupported')
      return 'unsupported'
    }

    if (Notification.permission === 'denied') {
      setStatus('denied')
      return 'denied'
    }

    if (Notification.permission === 'default') {
      setStatus('default')
      return 'default'
    }

    try {
      const who = await readPushAccount()
      const reg = await navigator.serviceWorker.ready
      /** Se da de alta sin esperar y, si queda suscrito, lo pinta. */
      const heal = (account: PushAccount) => {
        void tryAutoHeal(account).then(async () => {
          if (await reg.pushManager.getSubscription()) setStatus('subscribed')
        })
      }

      // La respuesta del servidor y la baja que provoca van en el mismo turno: entre las dos no puede colarse un alta.
      const found = await inPushTurn(async () => {
        const sub = await reg.pushManager.getSubscription()
        if (!sub || !who) return { sub, owned: true }
        // Validar la propiedad del endpoint: el SW puede devolver uno válido
        // pero asociado en BD a OTRO usuario (motorizado B entra en el device
        // de A sin cerrar sesión limpiamente). Ante la duda, el fallo es
        // `owned: true`: re-suscribir de más es peor que no hacer nada.
        const token = await tokenOf(who)
        if (!token) return null
        const me = await apiWithToken(token)
          .get<{
            data: { owned: boolean; exists: boolean }
          }>(`/push/subscriptions/me?endpoint=${encodeURIComponent(sub.endpoint)}`)
          .catch(() => ({ data: { owned: true, exists: true } }))
        // Entró otra cuenta mientras respondía: esta suscripción ya puede ser suya.
        if (!(await tokenOf(who))) return null
        if (!me.data.owned) {
          await sub.unsubscribe().catch(() => null)
          forgetSentEndpoint()
        }
        return { sub, owned: me.data.owned }
      })
      // El sondeo era de otra cuenta: no dice nada de la de ahora, que hace el suyo.
      if (!found) return 'granted'

      if (found.sub && found.owned) {
        // El endpoint puede haber rotado sin que el SW emita
        // `pushsubscriptionchange`. Si el actual ≠ el último que enviamos al
        // backend, reenviarlo en silencio.
        if (who && recallSentEndpoint() !== found.sub.endpoint) {
          lastAutoHealAtRef.current = 0
          void tryAutoHeal(who)
        }
        setStatus('subscribed')
        return 'subscribed'
      }
      // Permiso concedido y sin suscripción propia: el navegador rotó o revocó,
      // o la que había era de otra cuenta. Auto-heal silencioso, pero solo con
      // sesión: sin ella el POST termina en 401.
      if (found.sub) lastAutoHealAtRef.current = 0
      setStatus('granted')
      if (who) heal(who)
      return 'granted'
    } catch {
      setStatus('granted')
      return 'granted'
    }
  }, [tryAutoHeal])

  /**
   * Variante de `checkStatus` que salta el debounce del auto-heal. Para usarla
   * al iniciar sesión: el cambio de cuenta tiene que validar la propiedad del
   * endpoint de inmediato, sin esperar al tick de polling.
   */
  const forceRefresh = useCallback(async () => {
    lastAutoHealAtRef.current = 0
    return checkStatus()
  }, [checkStatus])

  useEffect(() => {
    void checkStatus()

    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkStatus()
    }
    document.addEventListener('visibilitychange', onVisibility)

    const onSwMessage = (ev: MessageEvent) => {
      if ((ev.data as { type?: string } | null)?.type === 'push-subscription-changed') {
        lastAutoHealAtRef.current = 0 // forzar auto-heal aunque esté en debounce
        void checkStatus()
      }
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage)
    }

    const interval = window.setInterval(() => {
      void checkStatus()
    }, AUTO_HEAL_MIN_INTERVAL_MS)

    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage)
      }
      window.clearInterval(interval)
    }
  }, [checkStatus])

  /**
   * Reacción al login. Sin esto, el motorizado que acaba de entrar espera hasta
   * un minuto —el tick del polling— antes de quedar suscrito, y un pedido que
   * entre en ese hueco no le suena.
   *
   * `SIGNED_IN` usa `forceRefresh` porque un cambio de cuenta tiene que validar
   * la propiedad del endpoint YA: si el device era de otro motorizado, el
   * debounce de 60s dejaría los avisos yendo a quien no toca.
   *
   * Los tres guards no son defensivos de más: sin ellos esto arrancaría el
   * flujo de suscripción en quien nunca concedió permiso, que es justo lo que
   * el diseño evita (el permiso se pide en el gesto, desde /perfil).
   */
  useEffect(() => {
    const { data } = getSupabaseBrowser().auth.onAuthStateChange((event, session) => {
      if (!session) return
      if (typeof Notification === 'undefined') return
      if (Notification.permission !== 'granted') return
      if (event === 'SIGNED_IN') void forceRefresh()
      else void checkStatus()
    })
    return () => data.subscription.unsubscribe()
  }, [checkStatus, forceRefresh])

  /**
   * Registra en PushManager y envía el endpoint al backend.
   *
   * ASUME que el permiso ya es `granted`: quien llama debe invocar
   * `Notification.requestPermission()` dentro del propio gesto del usuario,
   * porque iOS Safari rompe el contexto del gesto si hay render de por medio.
   */
  const subscribe = useCallback(async (): Promise<SubscribeResult> => {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      console.warn('[push] subscribe called without granted permission')
      await checkStatus()
      return { ok: false, reason: 'no-permission' }
    }
    setLoading(true)
    try {
      // De quién es el alta se fija al pulsar, no cuando el service worker responda.
      const who = await readPushAccount()
      const result: SubscribeResult = who
        ? await subscribeInternal(who)
        : { ok: false, reason: 'no-session' }
      await checkStatus()
      if (!result.ok) console.error('[push:subscribe]', result.reason)
      return result
    } catch (err) {
      // Red de seguridad: `subscribeInternal` maneja sus errores conocidos,
      // pero `readPushAccount` y `serviceWorker.ready` pueden lanzar.
      const name = err instanceof Error ? err.name : 'Unknown'
      console.error('[push:subscribe] unexpected throw', err)
      await checkStatus()
      return { ok: false, reason: `error:${name}` }
    } finally {
      setLoading(false)
    }
  }, [checkStatus, subscribeInternal])

  /**
   * Da de baja el dispositivo. Primero el backend, después el navegador.
   *
   * El orden importa y es distinto al del v1: si el DELETE falla y aun así
   * hiciéramos `sub.unsubscribe()`, quedaría una fila viva en BD apuntando a
   * un endpoint muerto mientras el motorizado cree que apagó los avisos. Se
   * seguirían intentando envíos contra ese endpoint hasta que el proveedor
   * devuelva 410. Ante un DELETE fallido no se toca nada local: devuelve
   * `false` y el estado sigue siendo `subscribed`, que es la verdad.
   *
   * `maxWaitMs`: al cerrar sesión no se espera a que termine un alta colgada. Si llega después al servidor, apunta a
   * una suscripción que este navegador ya dio de baja.
   */
  const unsubscribe = useCallback(
    async (maxWaitMs?: number): Promise<boolean> => {
      // La identidad se fija al pulsar (D-005): las esperas de abajo dan tiempo a que entre otra cuenta, y entonces ni
      // el DELETE (saldría con su sesión) ni la baja local (la suscripción del equipo ya sería suya).
      const touch = captureTouch()
      setLoading(true)
      try {
        const reg = await navigator.serviceWorker.ready
        // En su turno: un alta que ya salió podría llegar al servidor después de esta baja y deshacerla.
        const removed = await inPushTurn(async () => {
          const sub = await reg.pushManager.getSubscription()
          if (!sub) return true
          const signer = await signerForTouch(touch)
          if (signer === 'stale') return false
          // `delete` no envía body; el endpoint espera `{ endpoint }`, así
          // que se usa `request`, que es lo que hace también el v1. Va firmado
          // con el token de la misma lectura que confirmó la cuenta.
          await apiWithToken(signer?.token ?? null).request<void>('/push/subscriptions', {
            method: 'DELETE',
            body: { endpoint: sub.endpoint },
          })
          if ((await signerForTouch(touch)) === 'stale') return false
          await sub.unsubscribe()
          return true
        }, maxWaitMs)
        if (!removed) return false
        forgetSentEndpoint()
        // Evitar que el polling vuelva a suscribir de inmediato.
        lastAutoHealAtRef.current = Date.now()
        await checkStatus()
        return true
      } catch (err) {
        console.error('[push] unsubscribe failed', err)
        await checkStatus()
        return false
      } finally {
        setLoading(false)
      }
    },
    [checkStatus],
  )

  // ── Lista de dispositivos ───────────────────────────────────────────────────
  //
  // Va aparte del `status`: `status` responde «¿me llegan avisos AQUÍ?» y se
  // consulta cada 60 s; esto responde «¿en qué otros sitios te llegan?» y solo
  // interesa cuando alguien abre /perfil a mirar. Mezclarlas metería una
  // consulta por minuto para una pantalla que se abre una vez al mes.
  const [devices, setDevices] = useState<PushDevice[] | null>(null)
  const [devicesLoading, setDevicesLoading] = useState(false)

  const loadDevices = useCallback(async (): Promise<void> => {
    if (!(await hasActiveSession())) return
    setDevicesLoading(true)
    try {
      // El endpoint propio va como parámetro para que el servidor marque cuál
      // de la lista es este teléfono. Si no hay suscripción viva aquí, no se
      // manda y no se marca ninguno — que es la verdad, no un fallo.
      let propio: string | null = null
      try {
        const reg = await navigator.serviceWorker.ready
        propio = (await reg.pushManager.getSubscription())?.endpoint ?? null
      } catch {
        propio = null
      }
      const qs = propio ? `?endpoint=${encodeURIComponent(propio)}` : ''
      const res = await api.get<{ data: { devices: PushDevice[] } }>(`/push/subscriptions${qs}`)
      setDevices(res.data.devices)
    } catch (err) {
      console.error('[push] no se pudo listar los dispositivos', err)
      // `null` es «no lo sé», que la UI pinta distinto de «no tienes ninguno».
      setDevices(null)
    } finally {
      setDevicesLoading(false)
    }
  }, [])

  /**
   * Revoca UN dispositivo por su id.
   *
   * Devuelve `false` también cuando el servidor responde 200 pero `removed: 0`
   * —un id que ya no está, o que no es tuyo—. Un 200 no es prueba de que se
   * borrara algo, y quitar la fila de la pantalla sin haberla quitado de la
   * base es la mentira que esta lista no se puede permitir: la persona se iría
   * creyendo que apagó un teléfono que sigue recibiendo pedidos con el nombre
   * y la dirección del cliente en la vista previa.
   */
  const revokeDevice = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        const res = await api.request<{ data: { removed: number } }>('/push/subscriptions', {
          method: 'DELETE',
          body: { id },
        })
        const borrado = res.data.removed > 0
        await loadDevices()
        // Revocar el propio deja este navegador suscrito contra una fila que ya
        // no existe: `checkStatus` lo detecta y lo recoloca.
        await checkStatus()
        return borrado
      } catch (err) {
        console.error('[push] no se pudo revocar el dispositivo', err)
        return false
      }
    },
    [loadDevices, checkStatus],
  )

  return {
    status,
    loading,
    subscribe,
    unsubscribe,
    refresh: checkStatus,
    forceRefresh,
    devices,
    devicesLoading,
    loadDevices,
    revokeDevice,
  }
}
