'use client'

import type { PaymentQrView } from '@tindivo/contracts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '@/lib/api'

export interface PrepayInfo {
  businessName: string
  yapeNumber: string | null
  qrUrl: string | null
  /** La cuenta de cobro principal del local (Yape/Plin), la única que ve el cliente (0184). */
  paymentQr: PaymentQrView | null
  total: number
  status: string
  hasProof: boolean
  proofAttempt: number
  comprobantePrepagoUrl: string | null
}

export interface PrepayInfoView {
  /** Solo con una cuenta a la que pagar. `null` mientras no se tenga. */
  info: PrepayInfo | null
  /** Por qué falta. `null` también mientras se lee, y si el pedido ya no espera el pago. */
  problem: 'unreachable' | 'no-account' | null
  /** El servidor confirmó que el pedido ya no espera el pago: no hay a quién pagar. Un fallo de lectura no lo dice. */
  over: boolean
  reload: () => Promise<void>
}

const SONDEO_MS = 8000

/**
 * A quién y cuánto se paga un prepago. Si la lectura falla se repite con el sondeo, y al volver a la pestaña: hasta
 * tenerla, la pantalla no manda pagar. `orderId`: `null` si el pedido no espera el pago o no consta que sea suyo.
 * `turn`: de qué turno de pago se habla. Con otro se vuelve a leer, y `over` no pasa de uno a otro ni se deshace.
 */
export function usePrepayInfo(orderId: string | null, turn: string): PrepayInfoView {
  const [info, setInfo] = useState<PrepayInfo | null>(null)
  const [problem, setProblem] = useState<PrepayInfoView['problem']>(null)
  const [overTurn, setOverTurn] = useState<string | null>(null)
  const current = useRef(turn)
  current.current = turn

  const reload = useCallback(async () => {
    if (!orderId) return
    try {
      const { data } = await api.get<{ data: PrepayInfo }>(
        `/customer/orders/${orderId}/prepay-info`,
      )
      // Contestó tarde: habla de otro turno.
      if (current.current !== turn) return
      if (data.status && data.status !== 'awaiting_payment') {
        setOverTurn(turn)
        setInfo(null)
        setProblem(null)
        return
      }
      const account = data.paymentQr?.accountNumber ?? data.yapeNumber
      if (account) setInfo(data)
      setProblem(account ? null : 'no-account')
    } catch {
      setProblem('unreachable')
    }
  }, [orderId, turn])

  useEffect(() => {
    void orderId
    setInfo(null)
    setProblem(null)
  }, [orderId])
  useEffect(() => {
    void reload()
  }, [reload])

  const missing = Boolean(orderId) && !info
  useEffect(() => {
    if (!missing) return
    const retry = () => {
      if (document.visibilityState === 'visible') void reload()
    }
    const id = setInterval(retry, SONDEO_MS)
    document.addEventListener('visibilitychange', retry)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', retry)
    }
  }, [missing, reload])

  return { info, problem: info ? null : problem, over: overTurn === turn, reload }
}
