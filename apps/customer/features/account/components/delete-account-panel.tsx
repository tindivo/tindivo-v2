'use client'

import { ApiError } from '@tindivo/api-client'
import { TINDIVO_SUPPORT_WHATSAPP } from '@tindivo/core'
import { Button } from '@tindivo/ui'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFor, SessionChangedError } from '@/lib/api'
import { forgetAccount } from '@/lib/order-attempt'
import { useSavedAccount } from '@/lib/session-account'
import { signOutDevice } from '@/lib/sign-out'
import { getSupabaseBrowser } from '@/lib/supabase/client'
import { getSupportWhatsapp } from '@/lib/support'
import { keepShownAccount, openedForAnother } from '../shown-account'

/** La palabra que hay que escribir: un toque sin querer no borra una cuenta. */
export const CONFIRM_WORD = 'BORRAR'

/** `other`: la cuenta que está dentro no es la que abrió esta página. No se borra ninguna. */
type Phase = 'loading' | 'signed-out' | 'other' | 'ready' | 'working' | 'done'

interface Account {
  id: string
  email: string
}

/** Cómo se le dice a la persona cuál es, detrás de «la cuenta»: por su correo o, sin él, por su final. */
function AccountName({ account }: { account: Account | null }) {
  return (
    <>
      {account?.email ? 'de ' : 'terminada en '}
      <strong className="break-all text-ink">{account?.email || account?.id.slice(-4)}</strong>
    </>
  )
}

/**
 * El panel de /borrar-cuenta: iniciar sesión si falta, confirmar escribiendo
 * «BORRAR» y llamar a `DELETE /customer/account`. Los motivos del 409 vienen de
 * la API ya en español, y se muestran tal cual.
 */
export function DeleteAccountPanel() {
  const [phase, setPhase] = useState<Phase>('loading')
  /** La que está dentro al mirar: la que se enseña y la única que este panel borra. */
  const [account, setAccount] = useState<Account | null>(null)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [wa, setWa] = useState(TINDIVO_SUPPORT_WHATSAPP)
  const saved = useSavedAccount()

  const look = useCallback(async () => {
    const { data } = await getSupabaseBrowser().auth.getSession()
    const user = data.session?.user
    if (!user) {
      setPhase('signed-out')
      return
    }
    setAccount({ id: user.id, email: user.email ?? '' })
    if (openedForAnother(user.id)) {
      setPhase('other')
      return
    }
    keepShownAccount(user.id)
    setPhase('ready')
  }, [])

  useEffect(() => {
    getSupportWhatsapp().then(setWa)
  }, [])

  // Al abrir, y otra vez si cambia la cuenta: el correo de la anterior no se queda. Con el borrado en marcha manda su
  // respuesta, y ya hecho no hay nada que mirar.
  const looking = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (saved === undefined || saved === looking.current) return
    if (phase === 'working' || phase === 'done') return
    looking.current = saved
    setTyped('')
    void look()
  }, [saved, phase, look])

  const confirmed = typed === CONFIRM_WORD

  async function handleDelete() {
    if (!confirmed || !account) return
    setPhase('working')
    setError(null)
    try {
      // Si la sesión ya es de otra cuenta que la enseñada, `apiFor` falla sin enviar nada.
      await apiFor(account.id).request<void>('/customer/account', { method: 'DELETE' })
      forgetAccount(account.id)
      // La cuenta ya no existe: solo queda soltar el aparato. Un fallo aquí no
      // importa (el token ya no vale), así que no se muestra como error.
      await signOutDevice(account.id).catch(() => undefined)
      setPhase('done')
    } catch (err) {
      if (err instanceof SessionChangedError) {
        await look()
        return
      }
      setError(
        err instanceof ApiError
          ? err.message
          : 'No pudimos borrar tu cuenta. Revisa tu conexión e inténtalo de nuevo.',
      )
      setPhase('ready')
    }
  }

  const whatsappUrl = `https://wa.me/${wa}?text=${encodeURIComponent('Hola Tindivo, quiero borrar mi cuenta y mis datos. ')}`

  return (
    <section className="mt-8 rounded-[18px] border border-border bg-card p-5">
      {phase === 'loading' && <p className="text-[14px] text-ink-muted">Cargando…</p>}

      {phase === 'signed-out' && (
        <>
          <p className="text-[14px] leading-[1.55] text-ink/75">
            Para borrar tu cuenta primero tienes que iniciar sesión, para que sepamos que eres tú.
          </p>
          <Link
            href={`/entrar?next=${encodeURIComponent(`/borrar-cuenta${window.location.hash}`)}`}
            className="mt-3 inline-flex rounded-xl bg-brand px-4 py-2.5 text-[14px] font-semibold text-white"
          >
            Iniciar sesión
          </Link>
        </>
      )}

      {phase === 'other' && (
        <>
          <p role="alert" className="text-[14px] leading-[1.55] text-ink/75">
            No borramos nada: ahora está abierta la cuenta <AccountName account={account} />.
          </p>
          <Link
            href="/cuenta"
            className="mt-3 inline-flex rounded-xl bg-brand px-4 py-2.5 text-[14px] font-semibold text-white"
          >
            Ir a Cuenta
          </Link>
        </>
      )}

      {(phase === 'ready' || phase === 'working') && (
        <>
          <p className="text-[14px] leading-[1.55] text-ink/75">
            Vas a borrar la cuenta <AccountName account={account} />. Esto no se puede deshacer.
            Para confirmar, escribe <strong className="text-ink">{CONFIRM_WORD}</strong>.
          </p>
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoCapitalize="characters"
            autoComplete="off"
            aria-label={`Escribe ${CONFIRM_WORD} para confirmar`}
            disabled={phase === 'working'}
            className="mt-3 w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-[15px] outline-none focus:border-brand"
          />
          {error && (
            <p role="alert" className="mt-3 text-[13px] text-danger">
              {error}
            </p>
          )}
          <Button
            type="button"
            variant="danger"
            onClick={handleDelete}
            disabled={!confirmed || phase === 'working'}
            className="mt-3 w-full"
          >
            {phase === 'working' ? 'Borrando…' : 'Borrar mi cuenta definitivamente'}
          </Button>
        </>
      )}

      {phase === 'done' && (
        <p role="status" className="text-[14px] leading-[1.55] text-ink">
          Listo: tu cuenta se borró y tus pedidos quedaron sin tu nombre. Gracias por haber usado
          Tindivo.
        </p>
      )}

      <p className="mt-4 text-[13px] text-ink-muted">
        ¿No puedes iniciar sesión?{' '}
        <a href={whatsappUrl} target="_blank" rel="noreferrer" className="text-brand underline">
          Escríbenos por WhatsApp
        </a>{' '}
        y lo hacemos por ti.
      </p>
    </section>
  )
}
