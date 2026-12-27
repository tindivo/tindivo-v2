'use client'

import { TINDIVO_SUPPORT_WHATSAPP } from '@tindivo/core'
import { useEffect, useState } from 'react'
import { getSupportWhatsapp } from '@/lib/support'

/** Enlace de soporte por WhatsApp con contexto opcional del pedido. `label`: en vez del texto de siempre. */
export function SupportLink({ orderShortId, label }: { orderShortId?: string; label?: string }) {
  const [wa, setWa] = useState(TINDIVO_SUPPORT_WHATSAPP)

  useEffect(() => {
    getSupportWhatsapp().then(setWa)
  }, [])

  const text = orderShortId
    ? `Hola, necesito ayuda con mi pedido #${orderShortId}`
    : 'Hola, necesito ayuda con la app de Tindivo'
  const href = `https://wa.me/${wa}?text=${encodeURIComponent(text)}`
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex items-center gap-1.5 text-[13px] text-ink-muted ${label ? 'min-h-12' : ''}`}
    >
      <span aria-hidden="true">💬</span>
      {!label && '¿Algún problema? '}
      <span className="font-semibold text-success underline">{label ?? 'Escríbenos'}</span>
    </a>
  )
}
