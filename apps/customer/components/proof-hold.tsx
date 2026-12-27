import type { ProofSendResult } from '@/lib/proof-send'
import { CountdownBar, type CountdownBarView } from './countdown-bar'
import { SupportLink } from './support-link'

export const SIGN_IN = 'Debes iniciar sesión para subir el comprobante'

/** Los mismos textos que Android (`prepay_*` en su `strings.xml`). */
const AVISO: Partial<Record<ProofSendResult, string>> = {
  offline: 'No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.',
  failed: 'No pudimos enviar tu comprobante. Inténtalo de nuevo.',
  signedOut: SIGN_IN,
}

interface ProofHoldProps {
  result: ProofSendResult | null
  /** Lo que falló al elegir otra imagen. */
  error: string | null
  /** Esta pestaña u otra la está enviando ahora. */
  sending: boolean
  countdown: CountdownBarView | null
  shortId: string
  onNotPaid: () => void
}

/**
 * Lo que ve quien ya tocó enviar una captura, en vez de la cuenta del negocio: quizá ya transfirió, así que no se le
 * enseña ni el número, ni el QR, ni el monto hasta que el servidor conteste o diga «Todavía no pagué».
 */
export function ProofHold({
  result,
  error,
  sending,
  countdown,
  shortId,
  onNotPaid,
}: ProofHoldProps) {
  const ayuda = (
    <div className="mt-2">
      <SupportLink orderShortId={shortId} />
    </div>
  )
  if (result === 'sent' || result === 'notAwaiting') {
    return (
      <>
        <p role="status" className="text-[15px] font-semibold leading-snug text-ink">
          {result === 'sent'
            ? 'Recibimos tu comprobante. El negocio lo está revisando.'
            : 'Tu pedido ya no está esperando el pago. Estamos actualizando su estado.'}
        </p>
        {ayuda}
      </>
    )
  }
  const aviso = error ?? (result && AVISO[result])
  return (
    <>
      {countdown && countdown.fraction !== null && (
        <CountdownBar view={countdown} titulo="Sube tu captura" />
      )}
      {!sending && (
        <div role="status" className="mt-4">
          <h3
            className={`font-display text-[18px] font-bold leading-snug tracking-tight ${
              aviso ? 'text-danger' : 'text-ink'
            }`}
          >
            {aviso ?? 'No sabemos si llegó tu captura'}
          </h3>
          <p className="mt-1.5 text-[14px] leading-relaxed text-ink-muted">
            Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.
          </p>
        </div>
      )}
      {ayuda}
      {/* Se ofrece siempre que el servidor siga esperando el pago, también con el plazo vencido: ese plazo lo cuenta la
          hora del celular, que puede ir adelantada, y sin esta salida quien envió por error se quedaría sin pagar. */}
      {!sending && (
        <button
          type="button"
          onClick={onNotPaid}
          className="mt-1.5 min-h-11 text-[14px] font-semibold text-ink-muted underline underline-offset-4"
        >
          Todavía no pagué
        </button>
      )}
    </>
  )
}
