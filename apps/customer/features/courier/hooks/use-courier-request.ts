'use client'

import { ApiError } from '@tindivo/api-client'
import { useEffect, useState } from 'react'
import { useActiveCourierOrdersStore } from '@/lib/active-courier-orders'
import {
  isOtherAccountIn,
  NOT_SENT,
  SENT_BY_OTHER,
  SessionChangedError,
  UNKNOWN_BY_OTHER,
} from '@/lib/api'
import { useOnboarding } from '@/lib/onboarding-store'
import { isStillIn, useSavedAccount } from '@/lib/session-account'
import { createCourierOrder, type Requester } from '../lib/api'
import { type CustomerIdentity, loadFlowContext, loadIdentity } from '../lib/flow-context'
import { openCourierFlow } from '../lib/open-flow'
import { useCourierStore } from '../lib/store'
import type { CourierOrderResult } from '../types'

/**
 * Orquestador del flujo de "pedir entrega" — patrón `use-checkout.ts`: junta
 * la identidad del cliente, precarga el destino por defecto, y expone
 * `submit()` para el paso final (`confirm`/`person-details`).
 */
export function useCourierRequest() {
  const draft = useCourierStore((s) => s.draft)
  const updateDraft = useCourierStore((s) => s.updateDraft)
  const updatePoint = useCourierStore((s) => s.updatePoint)
  const fromBusiness = useCourierStore((s) => s.fromBusiness)
  const submitted = useCourierStore((s) => s.submitted)

  const [identity, setIdentity] = useState<CustomerIdentity | null>(null)
  const submitting = useCourierStore((s) => s.sending !== null)
  const [error, setError] = useState<string | null>(null)

  // Se recarga cada vez que se abre Entregas: quien inició sesión con la app
  // ya cargada (login al entrar, `open-flow.ts`) tiene que ver su «Soy yo».
  // El seguimiento también abre la hoja, pero no necesita nada de esto.
  const sheetOpen = useCourierStore((s) => s.open && s.step !== 'tracking')
  const account = useSavedAccount()
  useEffect(() => {
    // La hoja no se desmonta: el nombre y el celular de la cuenta anterior no se quedan.
    void account
    setIdentity(null)
    setError(null)
  }, [account])
  useEffect(() => {
    if (!sheetOpen || account === undefined) return
    let on = true
    void loadFlowContext()
      .then(({ identity: id }) => {
        if (on) setIdentity(id)
      })
      // Sin red, «Soy yo» no aparece; el formulario sigue.
      .catch(() => {})
    return () => {
      on = false
    }
  }, [sheetOpen, account])

  // Precarga el destino con la dirección por defecto del cliente SOLO cuando
  // el flujo entró desde un negocio (Main.dc.html: "Llevamos a" ya viene
  // relleno). En "otro lugar o persona" el destino lo escribe la persona.
  useEffect(() => {
    if (!fromBusiness || draft.destination.coordinates) return
    let on = true
    // La dirección viene de la misma carga de la apertura (`loadFlowContext`),
    // no de una consulta aparte.
    loadFlowContext()
      // La identidad de la MISMA carga, no la del render: si no, la dirección
      // llegaba antes que el nombre y el celular, quedaba guardada sin contacto
      // y la guarda de coordenadas ya no dejaba completarlo.
      .then(({ home: addr, identity: who }) => {
        if (!on || !addr) return
        updatePoint('destination', {
          contactName: who.name,
          contactPhone: who.phone,
          coordinates: addr.coordinates,
          referenceText: addr.referenceText,
        })
      })
      .catch(() => {})
    return () => {
      on = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromBusiness, identity])

  async function submit(utmSource?: string | null): Promise<CourierOrderResult | null> {
    // La sesión pudo iniciarse después de cargar la identidad: se pregunta de
    // nuevo antes de rendirse. Si de verdad no hay, se ABRE el login (antes
    // solo se decía con un texto, al final del pedido).
    let who: CustomerIdentity
    try {
      who = identity?.userId ? identity : await loadIdentity()
    } catch {
      // Sin red al leer el perfil: se dice, no se rompe el botón.
      setError('No pudimos conectarnos. Revisa tu señal y vuelve a tocar «Pedir entrega».')
      return null
    }
    if (!who.userId) {
      setIdentity(who)
      setError('Inicia sesión y vuelve a tocar «Pedir entrega».')
      useOnboarding.getState().openSheet({ next: null, inPlace: true })
      return null
    }
    if (who !== identity) setIdentity(who)
    // De quien era la pantalla: `who` puede ser ya la otra, si su identidad no había cargado.
    const owner = account ?? who.userId
    const mine = Symbol('solicitud')
    /** La hoja sigue siendo la de esta solicitud. Si no, lo que haya abierto se empezó después, y no se toca. */
    const still = () => useCourierStore.getState().sending === mine
    /** Esa hoja se retira y se dice en qué quedó. A otra cuenta que ya está pidiendo lo suyo no: creería que es suyo. */
    const tell = (message: string) => {
      if (still()) useCourierStore.getState().forget()
      if (!(isOtherAccountIn(owner) && useCourierStore.getState().open))
        useCourierStore.setState({ notice: { message, owner } })
      return null
    }
    const requester: Requester = { name: who.name || 'Cliente', phone: who.phone }
    useCourierStore.setState({ sending: mine })
    setError(null)
    try {
      const result = await createCourierOrder(draft, requester, owner, utmSource)
      if (isOtherAccountIn(owner)) return tell(SENT_BY_OTHER)
      if (still()) submitted(result)
      // La sesión se fue entretanto y la hoja se retiró: se abre el seguimiento, que es público.
      else if (!useCourierStore.getState().open)
        useCourierStore.getState().openTracking(result.shortId, result)
      // El banner «Entrega en curso» y el badge de «Pedidos» no esperan al
      // evento de Realtime: quien acaba de pedir tiene que verla al volver.
      void useActiveCourierOrdersStore.getState().recargar()
      return result
    } catch (err) {
      const refused =
        err instanceof SessionChangedError || (err instanceof ApiError && err.status < 500)
      if (isOtherAccountIn(owner)) return tell(refused ? NOT_SENT : UNKNOWN_BY_OTHER)
      if (!refused && !(still() && isStillIn(owner))) return tell(UNKNOWN_BY_OTHER)
      // No se creó nada y la hoja se retiró al irse la sesión. Si aún no se retiró, pide entrar el host.
      if (!still() && !isStillIn(owner)) void openCourierFlow()
      if (err instanceof ApiError) {
        setError(err.problem.detail ?? err.message)
      } else {
        setError('No pudimos crear tu solicitud. Intenta de nuevo.')
      }
      return null
    } finally {
      if (still()) useCourierStore.setState({ sending: null })
    }
  }

  return { draft, updateDraft, updatePoint, identity, submitting, error, submit }
}
