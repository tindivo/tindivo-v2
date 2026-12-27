import { CANCEL_REASONS } from '@tindivo/contracts'
import { describe, expect, it } from 'vitest'
import { cancelledCopy } from '../format'

/**
 * Qué se le dice al cliente SOBRE SU DINERO cuando su pedido se cancela.
 *
 * La frase «no se te cobró nada» solo puede salir si de verdad no salió dinero.
 * Quien decide lo contrario en la base es el trigger de devolución de la `0124`,
 * y su criterio es `payment_proof_status = 'verified'` — NO la existencia de una
 * captura. Mientras el único camino al pago verificado fue subir una foto, mirar
 * la captura daba el mismo resultado y nadie notó la diferencia.
 *
 * La `0181` abrió el segundo camino: la cajera confirma el pago contra su propia
 * cuenta de Yape/Plin y el pedido queda verificado SIN comprobante. Ahí las dos
 * lecturas dejan de coincidir, y la que miraba la captura producía la peor
 * contradicción posible del piloto: Tindivo cargándole la devolución al
 * restaurante mientras a quien puso el dinero le dice que no pagó.
 *
 * Este fichero es el que faltaba cuando ese bug entró: la suite estaba verde
 * porque nadie cubría el prepago pagado sin captura.
 */

const PREPAGO = 'prepaid'

describe('cancelledCopy · qué se dice sobre el dinero', () => {
  describe('prepago confirmado en directo (0181): pagó, y NO hay captura', () => {
    const pagoDirecto = {
      paymentIntent: PREPAGO,
      proofUrl: null,
      paymentVerifiedAt: '2026-08-20T22:00:00Z',
    }

    it('el negocio cancela: no niega el cobro y manda a coordinarlo', () => {
      const c = cancelledCopy('business_cancelled', pagoDirecto)
      expect(c.body).not.toContain('No se te cobró nada')
      expect(c.body).toContain('ya habías enviado tu pago')
    })

    it('Tindivo cancela: mismo criterio', () => {
      const c = cancelledCopy('admin_cancelled', pagoDirecto)
      expect(c.body).not.toContain('No se te cobró nada')
      expect(c.body).toContain('ya habías enviado tu pago')
    })
  })

  describe('prepago con captura subida: el camino de siempre, sin cambios', () => {
    const conCaptura = { paymentIntent: PREPAGO, proofUrl: 'uid/order/attempt-1.jpg' }

    it('sigue reconociendo el pago', () => {
      expect(cancelledCopy('business_cancelled', conCaptura).body).toContain(
        'ya habías enviado tu pago',
      )
    })
  })

  describe('prepago que nunca llegó a pagarse', () => {
    const sinPagar = { paymentIntent: PREPAGO, proofUrl: null, paymentVerifiedAt: null }

    it('sí puede decir que no se le cobró: no hubo pago ni verificación', () => {
      expect(cancelledCopy('business_cancelled', sinPagar).body).toContain('No se te cobró nada')
    })

    it('el vencimiento del plazo de pago no habla de dinero enviado', () => {
      expect(cancelledCopy('prepay_timeout', sinPagar).title).toBe('Se acabó el tiempo para pagar')
    })
  })

  describe('contraentrega: el dinero nunca salió antes de la entrega', () => {
    it('no se le atribuye ningún pago aunque haya verificación', () => {
      const c = cancelledCopy('business_cancelled', {
        paymentIntent: 'pending_cash',
        paymentVerifiedAt: '2026-08-20T22:00:00Z',
      })
      expect(c.body).toContain('No se te cobró nada')
    })
  })
})

/** Todos los motivos, con y sin pago, con y sin captura. Las frases son las de Android (`order_cancel_*`). */
describe('cancelledCopy · la tabla entera', () => {
  const ANTES = '2026-12-27T01:00:00Z'
  const DESPUES = '2026-12-27T01:05:00Z'
  const CAPTURAS = {
    'sin captura': { proofUrl: null, awaitingPaymentAt: ANTES, validatingAt: null },
    'sin revisar': { proofUrl: 'a/1.jpg', awaitingPaymentAt: ANTES, validatingAt: DESPUES },
    // Al rechazarla, el pedido vuelve a esperar el pago.
    rechazada: { proofUrl: 'a/1.jpg', awaitingPaymentAt: DESPUES, validatingAt: ANTES },
  }
  type Captura = keyof typeof CAPTURAS
  const filas = [...CANCEL_REASONS, 'uno_nuevo', null].flatMap((motivo) =>
    ['pending_cash', 'pending_yape', 'prepaid'].flatMap((paymentIntent) =>
      [null, DESPUES].flatMap((paymentVerifiedAt) =>
        (Object.keys(CAPTURAS) as Captura[]).flatMap((captura) =>
          ['delivery', 'pickup'].map((deliveryMethod) => ({
            motivo,
            paymentIntent,
            paymentVerifiedAt,
            captura,
            deliveryMethod,
          })),
        ),
      ),
    ),
  )

  type Fila = (typeof filas)[number]
  const FILA =
    '$motivo · $paymentIntent · confirmado $paymentVerifiedAt · $captura · $deliveryMethod' as const
  const copia = (fila: Fila) => cancelledCopy(fila.motivo, { ...fila, ...CAPTURAS[fila.captura] })
  const alRecibir = (f: Fila) => f.paymentIntent === 'pending_cash'
  const constaElPago = (f: Fila) => f.paymentVerifiedAt !== null || f.captura !== 'sin captura'
  const NIEGA_EL_PAGO = /no se te cobró|sin costo/i

  it.each(filas.filter(alRecibir))(`en efectivo: ${FILA}`, (fila) => {
    // No hay pago del que hablar, salvo el del motivo que es del comprobante.
    if (fila.motivo !== 'proof_rejected_final' && fila.motivo !== 'prepay_timeout') {
      expect(copia(fila).body).not.toMatch(/tu pago|comprobante/i)
    }
    expect(copia(fila).title).not.toBe('')
  })

  /**
   * Yape o adelantado, sin captura ni confirmación: pudo pagar y no haberla mandado. Tres motivos afirman que no se le
   * cobró. El texto espera el permiso de Jesús (2026-12-27); al cambiarlo, estas filas pasan a la prueba de abajo.
   */
  const sinConstancia = filas.filter((f) => !alRecibir(f) && !constaElPago(f))
  const niega = (f: Fila) => NIEGA_EL_PAGO.test(copia(f).body)
  describe('PENDIENTE de Jesús: sin constancia del pago se afirma que no se cobró', () => {
    for (const f of sinConstancia.filter(niega)) {
      it.todo(`${f.motivo} · ${f.paymentIntent} · ${f.deliveryMethod}`)
    }
  })
  it('las filas pendientes son esas y ninguna más', () => {
    expect([...new Set(sinConstancia.filter(niega).map((f) => f.motivo))].sort()).toEqual([
      'business_cancelled',
      'customer_cancelled',
      'pending_acceptance_timeout',
      'validation_timeout',
    ])
  })
  it.each(sinConstancia.filter((f) => !niega(f)))(`sin constancia del pago: ${FILA}`, (fila) => {
    const { title, body } = copia(fila)
    expect(title).not.toBe('')
    // El plazo del adelantado sí puede decir que no llegó el comprobante: es lo que venció.
    if (fila.motivo !== 'prepay_timeout') expect(body).toMatch(/WhatsApp/)
    expect(body).not.toMatch(/ya habías enviado tu pago/i)
  })

  it.each(
    filas.filter((f) => !alRecibir(f) && constaElPago(f)),
  )(`consta el pago: ${FILA}`, (fila) => {
    const { title, body } = copia(fila)
    expect(body).not.toMatch(/no se te cobró|sin costo|no recibimos tu comprobante/i)
    expect(title).not.toBe('Se acabó el tiempo para pagar')
    // A quien pagó se le dice a dónde ir, y no que pida (y pague) otra vez.
    expect(body).toMatch(/WhatsApp|Comunícate con Tindivo/)
    expect(body).not.toMatch(/volver a pedir|otro momento|intentarlo de nuevo/i)
  })

  it('pago único confirmado y cancelado por el restaurante', () => {
    const c = cancelledCopy('business_cancelled', {
      paymentIntent: 'pending_yape',
      paymentVerifiedAt: DESPUES,
    })
    expect(c).toMatchObject({
      title: 'El restaurante canceló tu pedido',
      body: 'Lamentablemente el restaurante no pudo tomar tu pedido. Como ya habías enviado tu pago, escríbenos por WhatsApp para coordinarlo.',
    })
  })

  it('pago único sin confirmar ni captura: como antes', () => {
    const c = cancelledCopy('business_cancelled', { paymentIntent: 'pending_yape' })
    expect(c.body).toContain('No se te cobró nada')
  })

  it.each<[Captura, string, string]>([
    [
      'sin captura',
      'Se acabó el tiempo para pagar',
      'Tu pedido fue cancelado porque no recibimos tu comprobante a tiempo. Puedes volver a pedir cuando quieras.',
    ],
    [
      'sin revisar',
      'No se revisó tu pago a tiempo',
      'No se pudo revisar tu pago a tiempo. Comunícate con Tindivo y revisamos tu caso.',
    ],
    [
      'rechazada',
      'No pudimos validar tu pago',
      'El negocio no pudo confirmar tu comprobante y se acabó el tiempo para pagar, así que cancelamos tu pedido. Si crees que hubo un error, escríbenos por WhatsApp y revisamos tu caso.',
    ],
  ])('se venció el plazo del prepago, %s', (captura, title, body) => {
    const c = cancelledCopy('prepay_timeout', { paymentIntent: 'prepaid', ...CAPTURAS[captura] })
    expect(c).toMatchObject({ title, body })
  })
})
