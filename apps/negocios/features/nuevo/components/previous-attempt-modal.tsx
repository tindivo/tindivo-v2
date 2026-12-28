'use client'

import { useDialogFocus } from '@tindivo/ui'
import { useRef } from 'react'

/**
 * El envío anterior no entró y los datos cambiaron. Solo se cierra eligiendo: ni Escape ni tocar fuera contestan nada, y el
 * foco entra en la caja y no en un botón, para que un Enter de más tampoco. Los dos botones pesan lo mismo: equivocarse
 * con uno crea dos pedidos, y con el otro pierde uno.
 */
export function PreviousAttemptModal({ onAnswer }: { onAnswer: (isSameOrder: boolean) => void }) {
  const boxRef = useRef<HTMLDivElement>(null)
  useDialogFocus(boxRef, { open: true })

  const buttonClass =
    'h-12 flex-1 cursor-pointer rounded-full border-2 border-brand bg-card px-4 text-[15px] font-bold text-ink transition-colors hover:bg-brand/[0.06] active:scale-[0.98]'
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4">
      <div
        ref={boxRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="previous-attempt-title"
        aria-describedby="previous-attempt-question"
        tabIndex={-1}
        className="w-full max-w-[400px] rounded-[20px] bg-card p-6 text-center shadow-elev-4 outline-none"
      >
        <h2 id="previous-attempt-title" className="mb-2 text-[17px] font-bold text-ink">
          Tu envío anterior no entró.
        </h2>
        <p id="previous-attempt-question" className="mb-5 text-[15px] text-ink">
          ¿Es el mismo pedido corregido o es otro?
        </p>
        <div className="flex gap-3">
          <button type="button" onClick={() => onAnswer(true)} className={buttonClass}>
            Es el mismo
          </button>
          <button type="button" onClick={() => onAnswer(false)} className={buttonClass}>
            Es otro
          </button>
        </div>
      </div>
    </div>
  )
}
