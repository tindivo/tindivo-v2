'use client'

import type { DeliveryMethod } from '@tindivo/contracts'
import { useEffect, useState } from 'react'
import { isLineOk, isReferenceOk } from '@/components/address-fields'
import { pointInPolygon } from '@/lib/coverage'
import { type GateType, missingGates } from '@/lib/order-gates'
import { type AppealData, type CancelledOrder, checkPaymentBlock } from '@/lib/payment-block'
import { isStillIn, useSavedAccount } from '@/lib/session-account'
import { getSupabaseBrowser } from '@/lib/supabase/client'

export type { GateType }

type OrderReadiness = {
  ready: boolean
  currentGate: GateType | null
  missingSteps: GateType[]
  loading: boolean
  refetch: () => Promise<void>
  blockedOrderShortId: string | null
}

/**
 * Qué le falta al cliente para poder pasar al checkout, y con qué método.
 *
 * `deliveryMethod` NO tiene valor por defecto a propósito: quien llame tiene que
 * decir para qué pedido pregunta. Un default silencioso a `'delivery'` habría
 * dejado pasar sin ruido cualquier sitio que se olvidara de pasarlo, y ese sitio
 * volvería a exigirle el mapa a quien va a recoger — que es justo el fallo que
 * este cambio viene a cerrar.
 */
export function useOrderReadiness(deliveryMethod: DeliveryMethod): OrderReadiness {
  const [profile, setProfile] = useState<{
    phone: string | null
    phone_verified_at: string | null
  } | null>(null)
  const [hasValidAddress, setHasValidAddress] = useState(false)
  const [isPaymentBlocked, setIsPaymentBlocked] = useState(false)
  const [blockedOrderShortId, setBlockedOrderShortId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [isAuthenticated, setIsAuthenticated] = useState(false)

  const supabase = getSupabaseBrowser()
  const account = useSavedAccount()

  async function fetchReadiness() {
    setLoading(true)
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession()
      const user = session?.user
      if (!user) {
        setIsAuthenticated(false)
        setProfile(null)
        setHasValidAddress(false)
        setIsPaymentBlocked(false)
        setBlockedOrderShortId(null)
        return
      }

      setIsAuthenticated(true)

      // 1. Verificar teléfono
      const { data: prof } = await supabase
        .from('customer_profiles')
        .select('phone, phone_verified_at')
        .eq('user_id', user.id)
        .maybeSingle()

      setProfile(prof)

      // 2. Verificar dirección en zona con línea y referencia válidas
      const { data: addresses } = await supabase
        .from('customer_addresses')
        .select('line, reference, coordinates_lat, coordinates_lng')
        .eq('user_id', user.id)

      if (addresses && addresses.length > 0) {
        const { getCoveragePolygon } = await import('@/lib/coverage')
        const polygon = await getCoveragePolygon()

        const anyValidInZone = addresses.some(
          (addr) =>
            isLineOk(addr.line) &&
            isReferenceOk(addr.reference) &&
            (polygon
              ? addr.coordinates_lat != null &&
                addr.coordinates_lng != null &&
                pointInPolygon(
                  {
                    lat: Number(addr.coordinates_lat),
                    lng: Number(addr.coordinates_lng),
                  },
                  polygon.polygon,
                )
              : true),
        )
        setHasValidAddress(anyValidInZone)
      } else {
        setHasValidAddress(false)
      }

      // 3. Verificar pedidos con proof_rejected_final sin resolver
      const { data: cancelledOrders } = await supabase
        .from('orders')
        .select('id, short_id, cancelled_at')
        .eq('customer_user_id', user.id)
        .eq('status', 'cancelled')
        .eq('cancel_reason', 'proof_rejected_final')

      // Precargar todas las apelaciones en una sola query
      const orderIds = (cancelledOrders ?? []).map((o) => o.id)
      const appealsMap: Record<string, AppealData> = {}

      if (orderIds.length > 0) {
        const { data: appeals } = await supabase
          .from('reports')
          .select('order_id, appeal_status, refund_status')
          .in('order_id', orderIds)
          .eq('type', 'rejected_proof_disputed')

        if (appeals) {
          for (const a of appeals) {
            if (a.order_id) appealsMap[a.order_id] = a
          }
        }
      }

      const blockResult = checkPaymentBlock(
        (cancelledOrders ?? []) as CancelledOrder[],
        (orderId) => appealsMap[orderId] ?? null,
      )

      // Contestó con esa cuenta ya fuera: el pedido que la bloquea no se le enseña a nadie más.
      if (!isStillIn(user.id)) return
      setIsPaymentBlocked(blockResult.blocked)
      setBlockedOrderShortId(blockResult.blockedOrderShortId)
    } catch (err) {
      console.error('[useOrderReadiness] Error fetching readiness:', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (account !== undefined) fetchReadiness()
  }, [account])

  // La REGLA vive en `lib/order-gates.ts` y se prueba sola; aquí solo se le
  // pasan los cuatro hechos que este hook fue a buscar a la red.
  const missingSteps: GateType[] = loading
    ? []
    : missingGates({
        isAuthenticated,
        phoneVerified: profile?.phone_verified_at != null,
        hasValidAddress,
        isPaymentBlocked,
        deliveryMethod,
      })

  return {
    ready: !loading && missingSteps.length === 0,
    currentGate: missingSteps[0] ?? null,
    missingSteps,
    loading,
    refetch: fetchReadiness,
    blockedOrderShortId,
  }
}
