'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import type { CheckoutViewModel } from '@/features/checkout/hooks/use-checkout'
import { keepDraft, takeDraft } from '@/lib/kept-draft'

const NAME = 'checkout'

/** Lo que se escribe o se elige en el checkout y no está ni en la bolsa ni en el perfil. */
type Written = Pick<CheckoutViewModel, 'customerNote' | 'name' | 'pickupTiming' | 'addressId'>
export type WrittenRef = { current: { account: string; written: Written } | null }

/**
 * Si la sesión se cae sola, el checkout de esa cuenta se desmonta con todo lo suyo: aquí se guarda para cuando vuelva
 * (`lib/kept-draft.ts`). Va en la página, que es la que sigue montada.
 */
export function useKeepCheckout(account: string | null | undefined): WrittenRef {
  const last: WrittenRef = useRef(null)
  const before = useRef(account)
  useEffect(() => {
    const left = before.current
    before.current = account
    if (left && left !== account && last.current?.account === left) {
      keepDraft(NAME, left, last.current.written)
      last.current = null
    }
  }, [account])
  return last
}

/** Con los datos de la cuenta ya cargados, vuelve lo suyo; desde ahí se apunta lo que va escribiendo. */
export function useRestoreCheckout(
  account: string | null,
  checkout: CheckoutViewModel,
  last: WrittenRef,
): void {
  const { authReady, addresses, customerNote, name, pickupTiming, addressId } = checkout
  const ready = account !== null && authReady

  // Una vez, al terminar la carga; después manda la persona.
  useLayoutEffect(() => {
    const kept = ready ? takeDraft<Written>(NAME, account) : null
    if (!kept) return
    checkout.setCustomerNote(kept.customerNote)
    checkout.setPickupTiming(kept.pickupTiming)
    if (kept.name) checkout.setName(kept.name)
    if (addresses.some((a) => a.id === kept.addressId)) checkout.setAddressId(kept.addressId)
  }, [ready])

  useEffect(() => {
    if (!ready) return
    last.current = { account, written: { customerNote, name, pickupTiming, addressId } }
  }, [ready, account, last, customerNote, name, pickupTiming, addressId])
}
