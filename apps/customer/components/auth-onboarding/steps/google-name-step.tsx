'use client'

import { UpdateCustomerProfileRequestSchema } from '@tindivo/contracts'
import { Button } from '@tindivo/ui'
import { type FormEvent, useEffect, useState } from 'react'
import { SwitchAccount } from '@/components/switch-account'
import { NOT_SENT } from '@/lib/api'
import { saveGoogleName } from '../persistence'

/** Camino Google: confirmar el nombre que aparecerá en el pedido. */
export function GoogleNameStep({
  active,
  initialName,
  userId,
  onDone,
}: {
  active: boolean
  initialName: string | null
  userId: string | null
  onDone: (fullName: string) => void
}) {
  const [name, setName] = useState(initialName ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // El nombre de Google llega async (resume): prellenar cuando aparezca.
  useEffect(() => {
    if (initialName) setName((cur) => cur || initialName)
  }, [initialName])

  const trimmed = name.trim()
  const valid = UpdateCustomerProfileRequestSchema.shape.fullName.safeParse(name).success

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!valid || busy || !userId) return
    setBusy(true)
    setError(null)
    try {
      await saveGoogleName({ userId, fullName: trimmed })
      onDone(trimmed)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar tu nombre')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-4">
        <h2 className="font-display text-[24px] font-bold leading-[1.1] tracking-tight text-ink">
          ¿Cómo te llamamos?
        </h2>
        <p className="mt-1.5 text-[14px] text-ink-muted">Este nombre aparecerá en tu pedido.</p>

        <label className="mt-5 block">
          <span className="mb-2 block font-mono text-[12px] font-semibold uppercase tracking-wide text-ink-muted">
            Nombre <span className="text-brand">*</span>
          </span>
          <input
            className="w-full rounded-2xl border border-ink/[0.06] bg-card px-4 py-3.5 text-[16px] font-medium text-ink outline-none transition-colors placeholder:text-ink-subtle focus:border-ink focus:ring-4 focus:ring-ink/[0.08]"
            placeholder="Tu nombre"
            value={name}
            onChange={(e) => setName(e.target.value.slice(0, 40))}
            autoComplete="name"
            maxLength={40}
            tabIndex={active ? 0 : -1}
          />
        </label>
        <div className="mt-1.5 flex justify-between text-[12px] text-ink-muted">
          <span>Mínimo 2 caracteres, solo letras.</span>
          <span className="tabular-nums">{name.length}/40</span>
        </div>

        {error && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {error}
          </p>
        )}
      </div>

      <div className="border-t border-ink/[0.04] px-4 pt-3.5 pb-6">
        {error === NOT_SENT ? (
          <SwitchAccount owner={userId} />
        ) : (
          <Button
            type="submit"
            className="w-full"
            disabled={!valid || busy}
            tabIndex={active ? 0 : -1}
          >
            {busy ? 'Guardando…' : 'Continuar'}
          </Button>
        )}
      </div>
    </form>
  )
}
