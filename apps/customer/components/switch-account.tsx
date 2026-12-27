'use client'

import { Button } from '@tindivo/ui'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { isOtherAccountIn } from '@/lib/api'
import { clearOnboardingResume } from '@/lib/onboarding-store'
import { SIGN_OUT_MESSAGE, signOutDevice } from '@/lib/sign-out'

interface SwitchAccountProps {
  /** De quién es lo que no se envió: con su cuenta dentro no se cierra nada. */
  owner: string | null
  /** A dónde va después de entrar. Sin él, a la pantalla donde está. */
  next?: string
}

/**
 * «Cambiar de cuenta», de un toque. Con otra cuenta dentro, /entrar no pide el ingreso: primero se cierra esa, solo en
 * este navegador, y la que había al tocar (`signOutDevice` la fija).
 */
export function SwitchAccount({ owner, next }: SwitchAccountProps) {
  const router = useRouter()
  const [working, setWorking] = useState(false)
  const [failed, setFailed] = useState(false)

  async function switchAccount() {
    setWorking(true)
    setFailed(false)
    if (isOtherAccountIn(owner)) {
      const result = await signOutDevice()
      if (result === 'ok') clearOnboardingResume()
      if (isOtherAccountIn(owner)) {
        setWorking(false)
        setFailed(true)
        return
      }
    }
    const back = next ?? window.location.pathname + window.location.search
    router.replace(`/entrar?next=${encodeURIComponent(back)}`)
  }

  return (
    <>
      <Button
        type="button"
        variant="brand"
        size="lg"
        className="w-full"
        disabled={working}
        onClick={switchAccount}
      >
        Cambiar de cuenta
      </Button>
      {failed && (
        <p role="alert" className="mt-2 text-center text-[13px] text-danger">
          {SIGN_OUT_MESSAGE.error}
        </p>
      )}
    </>
  )
}

interface SwitchAccountScreenProps extends SwitchAccountProps {
  message: string
}

/** Toda la pantalla: lo que había era de una cuenta que ya no está dentro. */
export function SwitchAccountScreen({ message, ...switchTo }: SwitchAccountScreenProps) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-[480px] flex-col items-center justify-center gap-6 px-6 text-center">
      <p role="alert" className="font-semibold text-[17px] text-ink leading-snug">
        {message}
      </p>
      <div className="w-full">
        <SwitchAccount {...switchTo} />
      </div>
    </main>
  )
}
