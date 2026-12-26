import { TINDIVO_SUPPORT_WHATSAPP } from '@tindivo/core'
import { Icon } from '@tindivo/ui'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { getSupportWhatsapp } from '@/lib/support'

interface AccountMenuProps {
  onDeleteAccount: () => void
  onSignOut: () => void
  onSignOutEverywhere: () => void
  signingOut: boolean
  signOutError: string | null
}

export function AccountMenu({
  onDeleteAccount,
  onSignOut,
  onSignOutEverywhere,
  signingOut,
  signOutError,
}: AccountMenuProps) {
  const [wa, setWa] = useState(TINDIVO_SUPPORT_WHATSAPP)

  useEffect(() => {
    getSupportWhatsapp().then(setWa)
  }, [])

  const whatsappUrl = `https://wa.me/${wa}?text=${encodeURIComponent('Hola Tindivo, tengo una consulta sobre mi cuenta. ')}`

  return (
    <div className="mt-5">
      <div className="mb-2">
        <div className="font-display font-bold tracking-tight text-[17px] text-ink">
          Más opciones
        </div>
      </div>
      <div className="overflow-hidden rounded-[18px] border border-border bg-card">
        <MenuItem href="/pedidos" icon="schedule" label="Historial completo" />
        <MenuItem external href={whatsappUrl} icon="chat" label="Ayuda y soporte" />
        <MenuItem href="/terminos" icon="description" label="Términos y privacidad" />
        <MenuItem
          href="/borrar-cuenta"
          icon="delete"
          label="Borrar mi cuenta"
          onClick={onDeleteAccount}
        />
        <button
          type="button"
          onClick={onSignOut}
          disabled={signingOut}
          className="flex w-full items-center gap-3 border-t border-border px-4 py-3.5 text-left text-[14px] font-medium text-danger transition-colors hover:bg-danger-soft"
        >
          <Icon name="logout" size={20} />
          <span className="flex-1">Cerrar sesión</span>
        </button>
      </div>

      {signOutError && (
        <p role="alert" className="mt-3 text-[13px] text-danger">
          {signOutError}
        </p>
      )}

      {/* Fuera de la tarjeta y en pequeño: es la salida de emergencia, no la de
          todos los días. Quien perdió el teléfono la busca; el resto no la ve. */}
      <button
        type="button"
        onClick={onSignOutEverywhere}
        disabled={signingOut}
        className="mt-3 w-full py-2 text-center text-[13px] text-ink-subtle underline underline-offset-4"
      >
        Perdí mi teléfono · cerrar sesión en todos los dispositivos
      </button>
    </div>
  )
}

interface MenuItemProps {
  href: string
  icon: string
  label: string
  external?: boolean
  onClick?: () => void
}

function MenuItem({ href, icon, label, external, onClick }: MenuItemProps) {
  const content = (
    <div className="group flex items-center gap-3 px-4 py-3.5 text-[14px] font-medium text-ink transition-colors hover:bg-surface-low">
      <Icon name={icon} size={20} className="text-ink-subtle" />
      <span className="flex-1">{label}</span>
      <Icon
        name={external ? 'open_in_new' : 'chevron_right'}
        size={18}
        className="text-ink-subtle transition-transform group-hover:translate-x-0.5"
      />
    </div>
  )

  if (external) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className="block">
        {content}
      </a>
    )
  }
  return (
    <Link href={href} onClick={onClick}>
      {content}
    </Link>
  )
}
