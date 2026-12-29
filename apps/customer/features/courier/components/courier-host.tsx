'use client'

import { BottomSheet, Button, ScreenHeader } from '@tindivo/ui'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect } from 'react'
import { SwitchAccountSheet } from '@/components/switch-account'
import { isOtherAccountIn, UNKNOWN_BY_OTHER } from '@/lib/api'
import { useOnboarding } from '@/lib/onboarding-store'
import { onAccountChange, useOtherAccountIn } from '@/lib/session-account'
import { openCourierFlow, resumeCourierAfterLogin } from '../lib/open-flow'
import { useCourierStore } from '../lib/store'
import { ConfirmSheet } from './confirm-sheet'
import { PinNoteSheet } from './map/pin-note-sheet'
import { RouteSheet } from './route-sheet'
import { TrackingSheet } from './tracking-sheet'
import { TripDetailsSheet } from './trip-details-sheet'

/**
 * Isla montada en `app/layout.tsx`, junto a `AuthOnboardingHost`/`BottomNav`
 * (mismo patrón): renderiza la hoja activa del store global de Tindivo
 * Entregas, para que cualquier botón "Pedir entrega" de la app —ficha del
 * negocio, directorio, home— pueda abrirla sin que una feature importe otra.
 */
export function CourierHost() {
  // Vuelta del login pedido al entrar a Entregas (ver `open-flow.ts`): al montar
  // —regreso de Google, que recarga— y cada vez que se cierra la hoja de login
  // —correo, sin recarga—. El retraso deja que el onboarding de Google reabra
  // antes sus pasos pendientes (nombre, celular), para no abrir encima.
  useEffect(() => {
    const t = setTimeout(() => void resumeCourierAfterLogin(), 800)
    const unsub = useOnboarding.subscribe((s, prev) => {
      if (prev.open && !s.open) void resumeCourierAfterLogin()
    })
    return () => {
      clearTimeout(t)
      unsub()
    }
  }, [])

  useEffect(
    () =>
      onAccountChange((ahora, antes) => {
        const { open, step, sending, notice, forget } = useCourierStore.getState()
        // Volvió: ya no hay que pedirle que entre. La duda sí se queda.
        if (ahora !== null && ahora === notice?.owner && notice.message !== UNKNOWN_BY_OTHER)
          useCourierStore.setState({ notice: null })
        if (antes === null) return
        forget()
        // Se quedó sin sesión a medio pedir: se pide entrar, no se cierra callada. Con la solicitud en camino se espera
        // a saber en qué quedó (`use-courier-request.ts`).
        if (ahora === null && open && step !== 'tracking' && !sending) void openCourierFlow()
      }),
    [],
  )

  return (
    <>
      {/* `useSearchParams` sin `Suspense` haría que todo el layout dejara de
          renderizarse en el servidor. */}
      <Suspense fallback={null}>
        <EntregasLink />
      </Suspense>
      <TripDetailsSheet />
      <RouteSheet />
      <PinNoteSheet />
      <ConfirmSheet />
      <TrackingSheet />
      <CourierNotice />
    </>
  )
}

const NOTICE_TITLE = 'Tindivo Entregas'

/** En qué quedó una solicitud cuya hoja ya se retiró. Con otra cuenta dentro, «Cambiar de cuenta»; si no, sus pedidos. */
function CourierNotice() {
  const router = useRouter()
  const pathname = usePathname()
  const notice = useCourierStore((s) => s.notice)
  const owner = notice?.owner ?? null
  // También se lee ahora: el aviso puede salir antes de que esta pestaña se entere de que entró otra.
  const other = useOtherAccountIn(owner) || (owner !== null && isOtherAccountIn(owner))
  const close = () => useCourierStore.setState({ notice: null })
  // Sus botones llevan a otra pantalla, y este host no se desmonta.
  useEffect(() => {
    void pathname
    useCourierStore.setState({ notice: null })
  }, [pathname])

  if (!notice) return null
  if (other) {
    return <SwitchAccountSheet title={NOTICE_TITLE} {...notice} next="/pedidos" onClose={close} />
  }
  return (
    <BottomSheet open label={NOTICE_TITLE} onClose={close}>
      <ScreenHeader title={NOTICE_TITLE} onBack={close} as="h2" />
      <div className="px-4 pt-1 pb-6">
        <p role="alert" className="mb-4 font-semibold text-[15px] text-ink leading-snug">
          {notice.message}
        </p>
        <Button
          type="button"
          variant="brand"
          size="lg"
          className="w-full"
          onClick={() => {
            close()
            router.push('/pedidos')
          }}
        >
          Ver mis pedidos
        </Button>
      </div>
    </BottomSheet>
  )
}

/**
 * `tindivo.com/entregas` redirige al inicio con `?entregas` (y `&lugar=` si es
 * el enlace de una tienda): aquí se abre el flujo y se limpia la URL, para que
 * recargar o volver atrás no lo abra otra vez.
 *
 * Escucha la URL y no solo la lee al montar: este host vive en el layout y no
 * se vuelve a montar, así que una navegación DENTRO de la app hacia
 * `/entregas` no abría nada. Limpiar la URL cambia los parámetros y vuelve a
 * correr el efecto, que ya no encuentra `entregas`: cada intención se consume
 * una sola vez.
 */
function EntregasLink() {
  const params = useSearchParams()
  useEffect(() => {
    if (!params.has('entregas')) return
    const placeId = params.get('lugar')
    const rest = new URLSearchParams(params.toString())
    rest.delete('entregas')
    rest.delete('lugar')
    const query = rest.toString()
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    )
    void openCourierFlow({ placeId })
  }, [params])
  return null
}
