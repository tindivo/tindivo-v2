'use client'

import { useEffect, useState } from 'react'
import { SwitchAccountScreen } from '@/components/switch-account'
import { BlockedView } from '@/features/checkout/components/blocked-view'
import { UnifiedCheckout } from '@/features/checkout/components/unified-checkout'
import { useCheckout } from '@/features/checkout/hooks/use-checkout'
import { useCheckoutValidation } from '@/features/checkout/hooks/use-checkout-validation'
import {
  useKeepCheckout,
  useRestoreCheckout,
  type WrittenRef,
} from '@/features/checkout/hooks/use-kept-checkout'
import { NOT_SENT, SENT_BY_OTHER, UNKNOWN_BY_OTHER } from '@/lib/api'
import { readAttempt } from '@/lib/order-attempt'
import { type ScreenAccount, useScreenAccount } from '@/lib/session-account'

/**
 * QUÉ SIGUE SIENDO PANTALLA COMPLETA Y QUÉ NO.
 *
 * `BlockedView` sí: con la cuenta pausada no hay pedido que hacer, así que
 * enseñar el checkout detrás sería enseñar un camino cerrado.
 *
 * El bloqueo de GPS ya NO. Es recuperable —basta salir al patio— y sustituir la
 * pantalla entera costaba el contexto de todo lo que el cliente acababa de
 * elegir. Ahora es una hoja sobre el checkout, montada junto al resto de hojas
 * en `unified-checkout`. Ver `geo-block-sheet.tsx`.
 *
 * Aquí vivía además un SEGUNDO `OtpVerificationSheet`, idéntico al que ya monta
 * `unified-checkout` y atado al mismo `showOtpSheet`: se abrían los dos, uno
 * encima del otro. Queda el de dentro, con las demás hojas.
 */
export default function CheckoutPage() {
  const screen = useScreenAccount()
  const written = useKeepCheckout(screen.account)
  if (screen.account === undefined) return <Cargando />
  return (
    <Checkout key={screen.account ?? ''} {...screen} account={screen.account} written={written} />
  )
}

function Cargando() {
  return (
    <main className="mx-auto max-w-[768px] px-4 pt-16">
      <div className="h-40 animate-pulse rounded-2xl bg-card" />
    </main>
  )
}

/**
 * Si la cuenta de esta pantalla se va, lo suyo —nombre, celular, dirección, nota— se retira en el acto. Con otra dentro
 * se dice y no se pasa a la suya: quien estaba por confirmar no debe acabar pidiendo con la cuenta de otra persona. Sin
 * nadie dentro se pide entrar, como al abrirla; si fue porque la sesión se cayó sola, lo escrito vuelve al entrar la
 * misma cuenta. Con un pedido en camino se espera a saber en qué quedó.
 */
function Checkout({
  account,
  now,
  gone,
  hold,
  written,
}: ScreenAccount & {
  account: string | null
  written: WrittenRef
}) {
  const checkout = useCheckout()
  useRestoreCheckout(account, checkout, written)
  const validation = useCheckoutValidation(checkout)
  const { blocked, confirmed, authReady, error, userId, loading } = checkout
  /** Mientras «Cambiar de cuenta» cierra la otra, la pantalla sigue siendo la del aviso. */
  const [otherSeen, setOtherSeen] = useState(false)
  if (otherSeen !== gone && (now || !gone)) setOtherSeen(gone)

  const waiting = account !== null && (Boolean(now) || otherSeen || loading || confirmed !== null)
  useEffect(() => {
    hold(waiting)
    return () => hold(false)
  }, [hold, waiting])

  // El pedido ya existe, pero en el navegador hay otra cuenta: no se abre hasta que entre quien lo hizo.
  if (confirmed?.shortId && error === SENT_BY_OTHER) {
    return (
      <SwitchAccountScreen message={error} owner={userId} next={`/pedido/${confirmed.shortId}`} />
    )
  }

  // El pedido ya existe y `placeOrder` lanzó la navegación al tracking, que es
  // donde el cliente ve el estado en vivo y puede cancelar. Esto es solo el
  // relevo hasta que la ruta nueva monta: sin él se vería por un instante el
  // checkout con el carrito ya vacío.
  if (confirmed) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-[480px] flex-col items-center justify-center gap-3 px-6">
        <div className="h-10 w-10 animate-spin rounded-full border-[3px] border-ink/10 border-t-brand" />
        <p className="text-[15px] text-ink-muted">Abriendo tu pedido…</p>
      </main>
    )
  }

  if (gone && !loading && otherSeen) {
    const message = account && readAttempt(account) ? UNKNOWN_BY_OTHER : NOT_SENT
    return <SwitchAccountScreen message={message} owner={account} next="/checkout" />
  }

  if (blocked) return <BlockedView />

  if (!authReady || gone) return <Cargando />

  return <UnifiedCheckout checkout={checkout} validation={validation} />
}
