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

    it('tampoco se afirma que no se cobró: el Yape va directo al negocio y aquí no consta', () => {
      expect(cancelledCopy('business_cancelled', sinPagar).body).not.toContain('cobró')
    })

    it('el vencimiento del plazo de pago no habla de dinero enviado', () => {
      expect(cancelledCopy('prepay_timeout', sinPagar).title).toBe('Se acabó el tiempo para pagar')
    })
  })

  describe('recojo en efectivo ya cobrado en caja', () => {
    it('ni «No se te cobró nada» ni «ya habías enviado tu pago»: el texto neutro', () => {
      const c = cancelledCopy('business_cancelled', {
        paymentIntent: 'pending_cash',
        paymentVerifiedAt: '2026-08-20T22:00:00Z',
        deliveryMethod: 'pickup',
      })
      expect(c.body).toBe(
        'Lamentablemente el restaurante no pudo tomar tu pedido. Puedes pedir en otro momento.',
      )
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

  it.each(filas.filter(alRecibir))(`en efectivo: ${FILA}`, (fila) => {
    // No hay pago del que hablar, salvo el del motivo que es del comprobante.
    if (fila.motivo !== 'proof_rejected_final' && fila.motivo !== 'prepay_timeout') {
      expect(copia(fila).body).not.toMatch(/tu pago|comprobante/i)
    }
    expect(copia(fila).title).not.toBe('')
    // «Sin costo» y «No se te cobró nada», solo si la caja no lo cobró (0224).
    const afirma = [
      'customer_cancelled',
      'validation_timeout',
      'pending_acceptance_timeout',
      'business_cancelled',
    ].includes(fila.motivo ?? '')
    expect(/no se te cobró|sin costo/i.test(copia(fila).body)).toBe(
      afirma && fila.paymentVerifiedAt === null,
    )
  })

  // El Yape va directo al negocio: sin captura ni confirmación, aquí no se sabe si pagó.
  it.each(
    filas.filter((f) => !alRecibir(f) && !constaElPago(f)),
  )(`sin constancia del pago: ${FILA}`, (fila) => {
    const { title, body } = copia(fila)
    expect(title).not.toBe('')
    expect(body).not.toMatch(/cobr|sin costo|ya habías enviado tu pago/i)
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

  /** `OrderTextRes.kt`, `withoutChargeClaimRes`. */
  it.each([
    [
      'customer_cancelled',
      'Tu pedido fue cancelado porque aún no estaba confirmado por el restaurante. Puedes volver a pedir cuando quieras.',
    ],
    [
      'validation_timeout',
      'No pudimos confirmar tu pedido a tiempo, así que lo cancelamos. Puedes volver a pedirlo.',
    ],
    [
      'pending_acceptance_timeout',
      'El negocio no respondió a tiempo, así que cancelamos tu pedido. Puedes volver a pedirlo.',
    ],
    [
      'business_cancelled',
      'Lamentablemente el restaurante no pudo tomar tu pedido. Puedes pedir en otro momento.',
    ],
  ])('%s, sin constancia del pago: el texto de Android', (motivo, body) => {
    for (const paymentIntent of ['prepaid', 'pending_yape', 'uno_nuevo']) {
      expect(cancelledCopy(motivo, { paymentIntent }).body).toBe(body)
    }
    // El efectivo que ya cobró la caja: el mismo texto.
    const cobrado = { paymentIntent: 'pending_cash', paymentVerifiedAt: DESPUES }
    expect(cancelledCopy(motivo, cobrado).body).toBe(body)
  })

  it('en efectivo, donde sí consta, se sigue diciendo', () => {
    const cuerpo = (motivo: string) => cancelledCopy(motivo, { paymentIntent: 'pending_cash' }).body
    expect(cuerpo('business_cancelled')).toContain('No se te cobró nada')
    for (const motivo of [
      'customer_cancelled',
      'validation_timeout',
      'pending_acceptance_timeout',
    ]) {
      expect(cuerpo(motivo)).toContain('sin costo')
    }
  })

  it('«Si ya pagaste, escríbenos» va solo si venció el plazo y no consta la captura', () => {
    for (const fila of filas) {
      const espera = fila.motivo === 'prepay_timeout' && !(constaElPago(fila) && !alRecibir(fila))
      expect(copia(fila).help).toBe(espera ? 'Si ya pagaste, escríbenos' : undefined)
    }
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
