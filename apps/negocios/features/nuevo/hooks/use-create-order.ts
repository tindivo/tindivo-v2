'use client'

import { ApiError, ApiHttpError } from '@tindivo/api-client'
import type { ManualOrderAttempt } from '@tindivo/contracts'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { useDashboard } from '@/components/dashboard/chrome'
import { api } from '@/lib/api'
import { notifyPaymentChanged } from '@/lib/payment-change-bus'
import { StaleSessionError, sessionOwner } from '@/lib/session-scope'
import { createKitchenSoundTrigger } from '@/lib/sound'
import { mapFormError, num } from '../lib/format'
import {
  type Answer,
  type Attempt,
  beginAttempt,
  type FormMemory,
  keepAttempt,
  type Question,
  releaseAttempt,
  type ServerSays,
  type Stop,
  settleAttempt,
} from '../lib/order-attempt'
import type { Payment } from '../types'

/** Banda de distancia. `null` = la cajera todavía no eligió. */
export type DistanceBand = 'near' | 'far'

export interface CreateOrderPayload {
  prep: number
  name: string
  phone: string
  reference: string
  payment: Payment
  /**
   * TOTAL con envío incluido, tal como la cajera se lo dijo al cliente. La
   * comida la deduce el RPC restando el envío de la banda (0129); esta pantalla
   * no resta nada, a propósito — el envío sale de una cadena de fallback que
   * solo la función de la DB resuelve, y un navegador que reste mal cobraría el
   * envío dos veces sin dejar rastro.
   */
  amount: string
  paysWith: string
  walletPart: string
  cashPart: string
  /**
   * SIN valor por defecto a propósito. El endpoint la exige (zod sin
   * `.optional()`), así que un pedido sin banda se rechaza con 422 en vez de
   * colarse como `near`. El selector de los dos botones se construye en la
   * Parte E; hasta entonces esto es el contrato, no la interacción.
   */
  band: DistanceBand | null
  /**
   * Fila del directorio que la cajera confirmó en el popup, o `null`.
   *
   * Es lo que le dice al motorizado a QUÉ fila escribirle el GPS al entregar.
   * Va `null` cuando el cliente es nuevo, cuando eligió "escribir dirección
   * nueva" o cuando editó el texto y se desvinculó — y en esos casos el RPC
   * CREA la fila a partir del teléfono y la referencia, así que la próxima vez
   * ya sale sola.
   */
  addressDirectoryId: string | null
}

/** Un doble toque no responde a un aviso que nadie alcanzó a leer. */
const READ_NOTICE_MS = 1000
/** Lo que se espera por los envíos anteriores, consultados a la vez: con mala señal, mejor avisar que tener a la cajera esperando. */
const ASK_MS = 5000

const YA_REGISTRADO =
  'Tu envío anterior ya quedó registrado. Revísalo en Pedidos antes de seguir. Solo si este es otro pedido, vuelve a tocar el botón.'

/** Lo que consta de un envío anterior. Una sesión vencida se deja pasar: tampoco saldría el pedido. */
async function askServer(key: string): Promise<ServerSays> {
  try {
    const { data } = await api.request<{ data: ManualOrderAttempt }>(
      `/business/orders/attempts/${key}`,
      { timeoutMs: ASK_MS },
    )
    if (data.state === 'created' && data.order?.status === 'cancelled') return 'cancelled'
    return data.state === 'unknown' ? 'unreachable' : data.state
  } catch (err) {
    if (err instanceof StaleSessionError) throw err
    const status = err instanceof ApiError || err instanceof ApiHttpError ? err.status : null
    if (status === 401) throw err
    return status === 404 ? 'unsupported' : 'unreachable'
  }
}

export function useCreateOrder() {
  const router = useRouter()
  const submittingRef = useRef(false)
  const memoryRef = useRef<FormMemory>({ previous: null, told: null, asked: null })
  /** El aviso de «ya hay un pedido reciente» que recibió ESTE formulario: enviarlo es decir que se creó sabiéndolo. */
  const noticeRef = useRef<{ key: string; shortId: string } | null>(null)
  /** Con el reloj de la pestaña: si la hora del equipo retrocede, los botones siguen respondiendo. */
  const askedAtRef = useRef(Number.NEGATIVE_INFINITY)
  /** ¿Sigue la cajera en este formulario? Un aviso que no vio no cuenta como dicho. */
  const isHereRef = useRef(false)
  useEffect(() => {
    isHereRef.current = true
    return () => {
      isHereRef.current = false
    }
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** «¿Es el mismo pedido corregido o es otro?», y el pedido que espera la respuesta. */
  const [asking, setAsking] = useState<{
    question: Question
    payload: CreateOrderPayload
    at: number
  } | null>(null)

  /**
   * CREAR ES LA ÚNICA MUTACIÓN QUE NO REFRESCABA EL TABLERO, Y POR ESO EL
   * PEDIDO RECIÉN HECHO "NO ESTABA".
   *
   * Las nueve acciones de `use-order-actions.ts` llaman a `refetchOrders()`
   * después de mutar. Esta no: hacía `router.replace('/')` y ya. Y como el
   * chrome del dashboard —que es quien tiene el estado `rows`— vive en el
   * LAYOUT, navegar `/nuevo → /` no lo remonta ni dispara ninguna consulta. El
   * tablero se quedaba tal cual estaba antes de abrir el formulario.
   *
   * Así que el pedido solo aparecía si llegaba el evento de Realtime. Y
   * Realtime se deja eventos por el camino: correlacionando en los logs de
   * producción la hora de cada pedido manual con el siguiente refresco del
   * tablero, del mismo negocio y en la misma sesión, unos salieron en ~1s y
   * otros tardaron 97s y 393s — el tiempo que tardaba el poll de respaldo en
   * pasar por ahí. El motorizado mientras tanto sí lo veía, porque su app
   * sondea cada 15s y recibe push.
   *
   * Esto lo vuelve determinista: el pedido está en `rows` ANTES de que el
   * tablero se pinte, sin depender de que llegue ningún evento.
   */
  const { refetchOrders } = useDashboard()

  const submit = async (payload: CreateOrderPayload, canSubmit: boolean) => {
    if (submittingRef.current || !canSubmit || asking) return
    if (performance.now() - askedAtRef.current < READ_NOTICE_MS) return
    await send(payload, null)
  }

  /** La respuesta de la cajera: el pedido que esperaba sale, con la clave de aquel o con una suya. */
  const answer = async (isSameOrder: boolean) => {
    // El segundo toque de un doble toque en «Pedir moto» cae sobre la pregunta recién abierta: no la contesta.
    if (submittingRef.current || !asking || performance.now() - asking.at < READ_NOTICE_MS) return
    setAsking(null)
    if (sessionOwner() !== asking.question.account) {
      // Entró otra cuenta: este pedido no sale a su nombre (CAX-D-002).
      setError(mapFormError(new StaleSessionError()))
      return
    }
    await send(asking.payload, { ...asking.question, isSameOrder })
  }

  const send = async (payload: CreateOrderPayload, answered: Answer | null) => {
    const triggerKitchenSound = createKitchenSoundTrigger()
    submittingRef.current = true
    setBusy(true)
    setError(null)

    const deliveryMethod = 'delivery'
    const amountN = num(payload.amount)
    const isCashish = payload.payment === 'pending_cash' || payload.payment === 'pending_mixed'
    const cleanPhone = payload.phone.replace(/\D/g, '')

    const orderPayload = {
      deliveryMethod,
      paymentIntent: payload.payment === 'pending_wallet' ? 'pending_yape' : payload.payment,
      // Sin `|| undefined`: el endpoint lo exige y el formulario no deja
      // enviar vacío. Mandar `undefined` aquí solo convertiría un aviso claro
      // en un 422.
      customerName: payload.name.trim(),
      customerPhone: cleanPhone || undefined,
      deliveryReference: payload.reference.trim() || undefined,
      deliveryDistanceBand: payload.band,
      prepTimeMinutes: payload.prep,
      totalAmount: amountN,
      clientPaysWith: isCashish && num(payload.paysWith) > 0 ? num(payload.paysWith) : undefined,
      yapeAmount: payload.payment === 'pending_mixed' ? num(payload.walletPart) : undefined,
      cashAmount: payload.payment === 'pending_mixed' ? num(payload.cashPart) : undefined,
      addressDirectoryId: payload.addressDirectoryId ?? undefined,
    }

    const account = sessionOwner()
    /** No se envía nada más: la cajera mira el tablero y decide si este es otro pedido. */
    const avisar = (mensaje: string) => {
      askedAtRef.current = performance.now()
      setError(mensaje)
      setBusy(false)
      submittingRef.current = false
      // Sin esperarlo: el aviso no depende de que el tablero alcance a refrescarse.
      if (sessionOwner() === account) void refetchOrders({ force: true })
    }

    const memory = memoryRef.current
    // «Es otro»: aquel queda pendiente por su cuenta, y este formulario ya no lo corrige.
    if (answered && !answered.isSameOrder && memory.previous?.key === answered.key) {
      memory.previous = null
    }
    let attempt: Attempt | Stop
    try {
      attempt = await beginAttempt(
        account,
        orderPayload,
        { ...memory, answer: answered },
        async (key) => {
          const says = await askServer(key)
          // Entró otra cuenta mientras se preguntaba: este pedido no sale a su nombre (CAX-D-002).
          if (sessionOwner() !== account) throw new StaleSessionError()
          return says
        },
      )
    } catch (err) {
      // No se envió nada, y lo pendiente sigue igual.
      setError(mapFormError(err))
      setBusy(false)
      submittingRef.current = false
      return
    }
    if ('stop' in attempt) {
      if (!isHereRef.current) {
        setBusy(false)
        submittingRef.current = false
        return
      }
      if (attempt.stop === 'changed' && attempt.question) {
        setAsking({ question: attempt.question, payload, at: performance.now() })
        setBusy(false)
        submittingRef.current = false
        return
      }
      memory.told = attempt.shown() ?? memory.told
      memory.asked = attempt.question
      if (attempt.stop === 'unreachable') {
        setError(mapFormError(null))
        setBusy(false)
        submittingRef.current = false
        return
      }
      avisar(
        attempt.stop === 'registered'
          ? YA_REGISTRADO
          : 'Hay un envío anterior que no sabemos si entró. Revísalo en Pedidos antes de seguir. Solo si este es otro pedido, vuelve a tocar el botón.',
      )
      return
    }
    memory.previous = attempt
    memory.asked = null
    memory.rejected = null

    /** Respuesta definitiva: la clave de este envío, y solo esa, deja de estar pendiente. */
    const soltar = () => {
      releaseAttempt(account, attempt.key)
      memory.previous = null
    }
    const avisarYaRegistrado = (mensaje = YA_REGISTRADO) => {
      soltar()
      avisar(mensaje)
    }

    try {
      const res = await api.post<{ data?: { replayed?: boolean } }>(
        '/business/orders',
        // Va siempre, también en null: sin él, el servidor cree que es un panel que no sabe confirmar (CAX-A-006).
        { ...orderPayload, previousNotice: noticeRef.current },
        attempt.key,
      )
      const replayed = res?.data?.replayed === true
      // Si con esta clave pudo viajar otro pedido, de aquel sigue sin saberse, también cuando la respuesta es repetida.
      memory.told = settleAttempt(account, attempt, replayed ? 'replayed' : 'new')
      // Mismos datos que un envío de hace rato: puede ser el pedido repetido del mismo vecino. Darlo
      // por creado lo perdería; crear otro sin preguntar podría duplicarlo.
      if (attempt.isOld && replayed) {
        avisarYaRegistrado(
          'Un pedido igual ya quedó registrado antes; ahora no se creó otro. Revísalo en Pedidos o en Historial. Si este es otro pedido, vuelve a tocar el botón.',
        )
        return
      }
      // El servidor devolvió el pedido que otro formulario acaba de enviar con los mismos datos. Puede ser su
      // reintento o un segundo pedido igual: va al tablero con un aviso, no con el sonido de creado. Quedarse aquí con el botón
      // activo haría que un toque de más creara el doble.
      const yaEstaba = attempt.isFromOtherForm && replayed
      soltar()
      // Entró otra cuenta mientras respondía: su pantalla no suena ni se mueve por un pedido ajeno (CAX-D-002).
      if (sessionOwner() !== account) return
      if (!yaEstaba) triggerKitchenSound()
      // `force` porque el cooldown de 1s no aplica aquí: acabamos de escribir y
      // sabemos que el servidor ya lo tiene. `refetchOrders` no rechaza nunca
      // —`usePolledQuery` se traga sus propios errores—, así que un fallo de red
      // deja el tablero como estaba pero NO atrapa a la cajera en el formulario.
      await refetchOrders({ force: true })
      if (sessionOwner() !== account) return
      if (yaEstaba) {
        // El aviso ámbar del panel: vive en el armazón, así que se sigue viendo en el tablero.
        notifyPaymentChanged(
          'Este pedido ya estaba registrado: no se creó otro. Si el cliente pidió dos iguales, crea el segundo desde Nuevo pedido.',
        )
      }
      router.replace('/')
    } catch (err) {
      // Un 409 con `previousShortId` no es de esta clave: hay un pedido reciente del mismo cliente y no se creó nada
      // (CAX-B-006). Lo que antes viajó con ella sigue sin confirmarse.
      if (err instanceof ApiError && err.problem.previousShortId) {
        noticeRef.current = { key: attempt.key, shortId: err.problem.previousShortId }
        memory.told = settleAttempt(account, attempt, 'new')
      } else if (err instanceof ApiError && err.status === 409 && attempt.wasMixed) {
        // Con esta clave viajaron dos pedidos y entró uno solo: del otro sigue sin saberse (D-R2-2).
        memory.told = settleAttempt(account, attempt, 'replayed')
      }
      if (err instanceof ApiError && err.status === 409) {
        // Se mira el estado y no el `code`, que cambió de `idempotency_conflict` a `conflict`: todos los
        // 409 de esta ruta quieren decir que no se creó nada y que hay un pedido que mirar.
        // O esta clave ya creó uno y los datos no coinciden (o aquel se canceló), o hay uno reciente del
        // mismo cliente hecho antes de que la API guardara las claves (CAX-B-006). El texto lo pone el
        // servidor, que sabe cuál de los dos es. Antes se reenviaba solo con otra clave: eso era el duplicado.
        // La API anterior a la 0311 respondía `idempotency_conflict` con un texto técnico: ese no se enseña.
        avisarYaRegistrado(err.code === 'conflict' ? err.message : undefined)
        return
      }
      // Un 4xx al PRIMER envío es definitivo: nada quedó sin confirmar. En un reintento no dice nada
      // del envío que se perdió, así que la clave se conserva; es seguro corregir y reenviar con ella
      // porque un rechazo no la consume en el servidor (0311). Un 401 no la suelta nunca: la cajera
      // vuelve a entrar y sigue con el mismo pedido (DA-33).
      const seRechazo =
        err instanceof StaleSessionError || (err instanceof ApiError && err.status < 500)
      if (seRechazo) memory.rejected = attempt
      if (!seRechazo) keepAttempt(account, attempt.key, 'unsure')
      else if (!attempt.isRetry) {
        if (err instanceof ApiError && err.status === 401) {
          keepAttempt(account, attempt.key, 'asked')
        } else soltar()
      }
      setError(mapFormError(err))
      setBusy(false)
      submittingRef.current = false
    }
  }

  return { submit, busy, error, isAsking: asking !== null, answer }
}
