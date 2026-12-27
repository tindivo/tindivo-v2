'use client'

import { Button } from '@tindivo/ui'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { isOtherAccountIn } from '@/lib/api'
import { clearOnboardingResume } from '@/lib/onboarding-store'
import { SIGN_OUT_MESSAGE, signOutDevice } from '@/lib/sign-out'

interface SwitchAccountProps {
  /** Quien armó el pedido: con su cuenta dentro no se cierra nada. */
  owner: string | null
  /** A dónde va después de entrar. */
  next: string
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
    router.replace(`/entrar?next=${encodeURIComponent(next)}`)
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
