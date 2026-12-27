import type { TrackingStep } from '@tindivo/contracts'
import type { Tracking } from '@/features/tracking/types'

export { soles } from '@/lib/format'

/**
 * Los cuatro pasos que ve el cliente. `short` es para el stepper horizontal, que
 * tiene un cuarto del ancho de la pantalla por etiqueta.
 *
 * El subtítulo de `received` NO promete una llamada. Decía «El restaurante te
 * llamará para confirmar» y se lo enseñaba a todo el mundo, cuando la llamada
 * antifraude solo alcanza a contraentrega de cliente nuevo, con strike o de monto
 * grande (`DECISIONS.md §7`) — al prepago no se le llama nunca. O sea que se lo
 * prometíamos a casi todos y lo cumplíamos con casi ninguno, que es la peor
 * combinación: el que no recibe la llamada se queda esperando un teléfono que no
 * va a sonar en vez de mirar su pedido.
 */
export const STEPS: { key: TrackingStep; label: string; short: string; sub: string }[] = [
  {
    key: 'received',
    label: 'Pedido recibido',
    short: 'Recibido',
    sub: 'Estamos confirmándolo con el restaurante',
  },
  { key: 'preparing', label: 'Preparando', short: 'Preparando', sub: 'Tu pedido está en cocina' },
  { key: 'ontheway', label: 'En camino', short: 'En camino', sub: 'El motorizado va en ruta' },
  { key: 'delivered', label: 'Entregado', short: 'Entregado', sub: '¡Buen provecho!' },
]

/**
 * Los mismos cuatro pasos, con el tercero dicho para un recojo.
 *
 * El tercer paso es POSICIONAL —«salió de cocina, todavía no lo tiene el
 * cliente»— y por eso `ready_for_pickup` se proyecta ahí (ver
 * `STATUS_TO_TRACKING`). Lo que no se puede compartir son las PALABRAS: «En
 * camino · El motorizado va en ruta» sobre una bolsa que espera en el mostrador
 * manda al cliente a asomarse a su puerta mientras su comida se enfría a tres
 * cuadras.
 *
 * Se rehace el array en vez de mutar `STEPS` porque `STEPS` es una constante
 * compartida y exportada: una copia por render de una lista de cuatro objetos
 * cuesta nada al lado de que dos pantallas se pisen la misma referencia.
 */
export function stepsFor(deliveryMethod: string): typeof STEPS {
  if (deliveryMethod !== 'pickup') return STEPS
  return STEPS.map((s) =>
    s.key === 'ontheway'
      ? {
          ...s,
          label: 'Listo para recoger',
          short: 'Listo',
          sub: 'Pásalo a recoger en el local',
        }
      : s,
  )
}

/** Venció el plazo de pago: quien ya transfirió tiene que escribir, no pagar otro pedido. Texto de Android. */
export const PAID_HELP = 'Si ya pagaste, escríbenos'

/**
 * Copy de la pantalla de cancelado (DECISIONS §estados / prototipo).
 *
 * Ramifica por método de pago además de por motivo: para un prepago con
 * comprobante subido, "no se te cobró nada" es falso — el dinero ya salió a la
 * cuenta del restaurante.
 *
 * Y desde la 0224 ramifica también por MÉTODO DE ENTREGA, por un motivo más
 * duro que el matiz: `pickup_no_show` y el no-show del motorizado comparten
 * `cancel_reason = 'no_show'`, así que un recojo que nadie recogió recibía la
 * frase del delivery — «el motorizado llegó a la dirección y no logró
 * encontrarte»— sobre algo que no ocurrió. Nadie fue a ninguna dirección: la
 * bolsa se quedó en el mostrador.
 *
 * SOBRE LA DEVOLUCIÓN. Aquí decía que la política estaba sin decidir. Ya lo
 * está para el recojo (DECISIONS §8): se le guarda hasta el cierre y no se
 * devuelve, y eso se le dice en el CHECKOUT, antes de pagar, que es donde
 * evita la discusión. Esta pantalla no lo repite a propósito — quien la está
 * leyendo ya perdió su comida, y restregarle la condición no impide nada que
 * el aviso previo no impidiera ya. Lo que sí hace es dejar la puerta abierta a
 * WhatsApp, que es donde el negocio puede ser generoso caso a caso.
 */
export function cancelledCopy(
  reason: string | null,
  opts?: {
    paymentIntent?: string
    proofUrl?: string | null
    paymentVerifiedAt?: string | null
    deliveryMethod?: string
    awaitingPaymentAt?: string | null
    validatingAt?: string | null
  },
): {
  eyebrow: string
  title: string
  body: string
  /** En vez del enlace de ayuda de siempre. */
  help?: string
} {
  // Pagó de verdad: prepago o pago único (`pending_yape`, 0302) con comprobante
  // subido, O con el negocio dando el pago por recibido en su cuenta sin captura
  // de por medio (0181).
  //
  // La segunda mitad NO es un caso raro y tiene que estar: el trigger de
  // devolución (0124) decide por `payment_proof_status = 'verified'`, así que
  // en ese escenario Tindivo le carga al restaurante la devolución mientras
  // esta pantalla —si mirase solo la captura— le dice al cliente que no se le
  // cobró nada. Las dos frases sobre el mismo dinero, y opuestas.
  const yaPago =
    (opts?.paymentIntent === 'prepaid' || opts?.paymentIntent === 'pending_yape') &&
    (Boolean(opts?.proofUrl) || Boolean(opts?.paymentVerifiedAt))
  // Solo en efectivo sin cobrar consta que no salió dinero: en un recojo la caja cobra al aceptar (0224), y a quien pagó
  // ahí tampoco se le dice que «envió» su pago. El Yape va directo al negocio: sin captura ni confirmación, aquí no se
  // sabe si pagó, y no se afirma nada (textos de Android, `withoutChargeClaimRes`; Jesús, 2026-12-27).
  const nadaCobrado = opts?.paymentIntent === 'pending_cash' && !opts.paymentVerifiedAt

  switch (reason) {
    case 'customer_cancelled':
      return {
        eyebrow: 'Pedido cancelado',
        title: 'Cancelaste tu pedido',
        body: yaPago
          ? 'Cancelaste tu pedido. Como ya habías enviado tu pago, escríbenos por WhatsApp para coordinarlo.'
          : nadaCobrado
            ? 'Tu pedido fue cancelado sin costo porque aún no estaba confirmado por el restaurante. Puedes volver a pedir cuando quieras.'
            : 'Tu pedido fue cancelado porque aún no estaba confirmado por el restaurante. Puedes volver a pedir cuando quieras.',
      }
    case 'prepay_timeout':
      // También vence el plazo de la cajera para revisar la captura (0287), y a
      // quien la mandó no se le dice que no llegó. Rechazada, el pedido volvió a
      // esperar el pago después de haberla recibido. Textos de Android.
      if (yaPago) {
        const rechazada =
          Date.parse(opts?.awaitingPaymentAt ?? '') > Date.parse(opts?.validatingAt ?? '')
        return rechazada
          ? {
              eyebrow: 'Pedido cancelado',
              title: 'No pudimos validar tu pago',
              body: 'El negocio no pudo confirmar tu comprobante y se acabó el tiempo para pagar, así que cancelamos tu pedido. Si crees que hubo un error, escríbenos por WhatsApp y revisamos tu caso.',
            }
          : {
              eyebrow: 'Pedido cancelado',
              title: 'No se revisó tu pago a tiempo',
              body: 'No se pudo revisar tu pago a tiempo. Comunícate con Tindivo y revisamos tu caso.',
            }
      }
      return {
        eyebrow: 'Pedido cancelado',
        title: 'Se acabó el tiempo para pagar',
        body: 'Tu pedido fue cancelado porque no recibimos tu comprobante a tiempo. Puedes volver a pedir cuando quieras.',
        help: PAID_HELP,
      }
    case 'validation_timeout':
    case 'pending_acceptance_timeout':
      return {
        eyebrow: 'Pedido cancelado',
        title: 'No pudimos confirmar tu pedido',
        body: yaPago
          ? 'El restaurante no respondió a tiempo, así que cancelamos tu pedido. Como ya habías enviado tu pago, escríbenos por WhatsApp para coordinarlo.'
          : nadaCobrado
            ? 'El restaurante no respondió a tiempo, así que cancelamos tu pedido sin costo. Puedes intentarlo de nuevo.'
            : reason === 'validation_timeout'
              ? 'No pudimos confirmar tu pedido a tiempo, así que lo cancelamos. Puedes volver a pedirlo.'
              : 'El negocio no respondió a tiempo, así que cancelamos tu pedido. Puedes volver a pedirlo.',
      }
    case 'business_cancelled':
      return {
        eyebrow: 'Pedido cancelado',
        title: 'El restaurante canceló tu pedido',
        body: yaPago
          ? 'Lamentablemente el restaurante no pudo tomar tu pedido. Como ya habías enviado tu pago, escríbenos por WhatsApp para coordinarlo.'
          : nadaCobrado
            ? 'Lamentablemente el restaurante no pudo tomar tu pedido. No se te cobró nada. Puedes pedir en otro momento.'
            : 'Lamentablemente el restaurante no pudo tomar tu pedido. Puedes pedir en otro momento.',
      }
    case 'admin_cancelled':
      return {
        eyebrow: 'Pedido cancelado',
        title: 'Cancelamos tu pedido',
        body: yaPago
          ? 'Tuvimos que cancelar tu pedido. Como ya habías enviado tu pago, escríbenos por WhatsApp para coordinarlo.'
          : 'Tuvimos que cancelar tu pedido. Si quieres saber qué pasó, escríbenos por WhatsApp.',
      }
    case 'proof_rejected_final':
      return {
        eyebrow: 'Pedido cancelado',
        title: 'No pudimos verificar tu pago',
        body: 'El restaurante no pudo confirmar el comprobante que enviaste. Si crees que hubo un error, escríbenos por WhatsApp.',
      }
    case 'no_show':
      // EL MISMO `cancel_reason` PARA DOS HECHOS DISTINTOS, y por eso se
      // ramifica aquí y no en la base: `pickup_no_show` reusa 'no_show' a
      // propósito —es el mismo motivo de negocio y cuenta para los mismos
      // strikes— pero lo que hay que contarle al cliente no se parece en nada.
      if (opts?.deliveryMethod === 'pickup') {
        return {
          eyebrow: 'Pedido cancelado',
          title: 'Tu pedido se quedó sin recoger',
          body: 'Lo tuvimos listo en el mostrador hasta la hora de cierre. Escríbenos por WhatsApp y lo vemos contigo.',
        }
      }
      // Sin acusar: el motorizado pudo no dar con la puerta, y el cliente pudo
      // no oír la llamada.
      return {
        eyebrow: 'Pedido cancelado',
        title: 'No pudimos entregarte el pedido',
        body: 'El motorizado llegó a la dirección y no logró encontrarte. El pedido volvió al restaurante. Escríbenos por WhatsApp y lo vemos contigo.',
      }
    default:
      return {
        eyebrow: 'Pedido cancelado',
        title: 'Tu pedido fue cancelado',
        body: 'Tu pedido fue cancelado. Si tienes dudas, escríbenos por WhatsApp.',
      }
  }
}

/**
 * Qué se le enseña al cliente sobre cuándo llega su pedido.
 *
 * Lo que había antes contaba los minutos hasta `estimated_ready_at` —cuándo la
 * comida está LISTA, no cuándo llega— y, si ese campo venía nulo, devolvía un
 * "25–35 min" inventado. Las dos cosas eran mentira en direcciones opuestas.
 *
 * Ahora: ETA = estimated_ready_at + rango de trayecto, y si no hay base para
 * calcularlo no se enseña nada. Nunca una hora exacta: siempre un rango.
 */
export type EtaView =
  | { kind: 'none' }
  | { kind: 'ready' }
  | { kind: 'imminent' }
  | { kind: 'range'; min: number; max: number }

export function etaView(data: Tracking, now: number = Date.now()): EtaView {
  // 1. El motorizado ya está en la puerta. La tarjeta de llegada con el
  //    WhatsApp ocupa ese sitio; dos mensajes compitiendo confunden.
  if (data.arrivedAtCustomerAt) return { kind: 'none' }
  if (data.status === 'delivered' || data.status === 'cancelled') return { kind: 'none' }

  // 1-bis. LA BOLSA YA ESTÁ EN EL MOSTRADOR. No hay nada que estimar y el
  //        titular ya lo dice; un número al lado solo puede contradecirlo.
  //        Es el equivalente exacto, para un recojo, de la regla de arriba.
  if (data.status === 'ready_for_pickup') return { kind: 'ready' }

  // 2. La cajera marcó listo antes de tiempo. Desde la 0120 eso RECORTA
  //    `estimated_ready_at` al lead de cola (10 min) en vez de dejarlo con la
  //    hora vieja, así que el reloj ya no anuncia cocción que no existe y el
  //    rango se puede calcular igual que en cualquier otro pedido: la comida
  //    está hecha, pero la entrega todavía necesita que un motorizado pase por
  //    el local. Solo cuando ese margen ya venció se dice "listo" sin número.
  if (data.readyEarlyUsed && !data.estimatedReadyAt) return { kind: 'ready' }

  // 3. Sin reloj de cocción no hay nada que calcular. Pasa en
  //    `awaiting_payment`: el reloj no arranca hasta verificar el comprobante.
  if (!data.estimatedReadyAt) return { kind: 'none' }

  const ready = Date.parse(data.estimatedReadyAt)
  if (!Number.isFinite(ready)) return { kind: 'none' }

  /*
   * EN UN RECOJO NO SE SUMA TRAYECTO, porque el que se mueve es el cliente.
   *
   * Esto estaba mal durante TODO el ciclo del recojo, no solo al final: con la
   * comida a cinco minutos de estar lista, la pantalla prometía 25–30 porque le
   * añadía el viaje de una moto que no existe. Y al final del camino el error
   * se volvía visible —«Listo para recoger» junto a «Llega en 20–25 min», en la
   * misma caja— que es como se encontró.
   *
   * `stepsFor`, `getStatusMessage` y `alertFor` sí se adaptaron al recojo en la
   * 0220; esta función se quedó fuera porque no habla de estados sino de
   * minutos, y nadie fue a buscarla ahí.
   */
  const travel =
    data.deliveryMethod === 'pickup'
      ? { min: 0, max: 0 }
      : (data.travelMinutes ?? { min: 20, max: 25 })
  const min = Math.ceil((ready + travel.min * 60_000 - now) / 60_000)
  const max = Math.ceil((ready + travel.max * 60_000 - now) / 60_000)

  // Dentro de la ventana o pasada: un rango negativo no dice nada.
  if (min <= 0) return { kind: 'imminent' }
  return { kind: 'range', min, max }
}

/** El texto del ETA, o `null` si no hay nada que enseñar. */
export function etaLabel(data: Tracking, now: number = Date.now()): string | null {
  const v = etaView(data, now)
  if (v.kind === 'none') return null
  if (v.kind === 'ready') return 'Ya está listo'
  if (v.kind === 'imminent') return 'En cualquier momento'
  // Un rango de un solo número se dice como un número. Pasa en recojo, donde no
  // hay trayecto que sumar y los dos extremos salen iguales: «12–12 min» se lee
  // como un error de la pantalla, no como una estimación.
  return v.min === v.max ? `${v.min} min` : `${v.min}–${v.max} min`
}

/**
 * El subtítulo del paso, afinado por estado. Pide solo `key` y `sub` y no el
 * `STEPS[0]` entero: el hero construye un paso de emergencia si el índice se
 * sale de la lista, y ese no tiene por qué traer la etiqueta corta del stepper.
 *
 * `proofInDoubt`: quizá ya transfirió (`lib/proof-note.ts`), así que no se le dice «Paga ahora». `noAccount`: tampoco,
 * mientras no se sepa a quién.
 */
export function getStepSub(
  s: Pick<(typeof STEPS)[0], 'key' | 'sub'>,
  data: Tracking,
  proofInDoubt = false,
  noAccount = false,
): string {
  if (proofInDoubt) return 'Sube tu captura'
  if (s.key === 'received' && data.paymentIntent === 'prepaid') {
    if (data.status === 'pending_acceptance' || (data.status === 'validando' && !data.proofUrl)) {
      return 'Esperando confirmación de disponibilidad'
    }
    if (data.status === 'awaiting_payment') {
      return noAccount ? 'Restaurante confirmó' : 'Restaurante confirmó. Paga ahora'
    }
    if (data.status === 'validando' && data.proofUrl) return 'Verificando tu comprobante de pago'
    if (data.status === 'confirmed') return 'Pago verificado. En preparación'
  }
  return s.sub
}

/** Mensaje informativo del footer según estado y método de pago. */
export function getStatusMessage(data: Tracking, current: TrackingStep | null): string {
  if (current === 'delivered') return '¡Tu pedido fue entregado! Buen provecho.'

  // El pedido ya salió del local. Estos dos casos caían al mensaje genérico del
  // final, que decía «ya está en preparación» con el motorizado tocando el
  // timbre. Van antes que la rama de prepago porque un prepago en camino
  // también se comía ese texto.
  if (data.arrivedAtCustomerAt) {
    return 'El motorizado ya llegó a tu domicilio y te está esperando.'
  }
  if (current === 'ontheway') {
    // En un recojo el tercer paso no significa «salió»: significa que la bolsa
    // está en el mostrador esperando. Decirle lo otro le haría esperar en su
    // casa un motorizado que no existe.
    if (data.deliveryMethod === 'pickup') {
      /*
       * «Y PAGAS AHÍ» SOLO SI QUEDA ALGO QUE PAGAR (0224).
       *
       * Esto preguntaba por `paymentIntent`, o sea por lo que el cliente
       * PENSABA pagar al pedir, y desde la 0224 eso ya no dice si el dinero
       * entró: un recojo «ahora» se cobra en la caja AL ACEPTAR, antes de que
       * nadie toque una sartén. Cuando la comida sale del horno ese cliente
       * lleva pagado toda la cocción, y la pantalla le seguía mandando a pagar
       * por segunda vez justo cuando iba camino del mostrador.
       *
       * `paymentVerifiedAt` es la pregunta correcta y ya viajaba en el tracking
       * (0183): significa «alguien confirmó que el dinero llegó», y lo escriben
       * las dos vías —`validate_order` al aprobar la captura del prepago y
       * `accept` al cobrar en el mostrador—.
       *
       * El prepago SIGUE con su rama, sumada y no sustituida: la escritura de
       * `payment_verified_at` en un prepago la hace `validate_order`, y un
       * recojo manual que la cajera cree ya prepagado no pasa por ahí. Sin
       * `paymentIntent` en la condición, ese pedido volvería a pedir dinero.
       * Lo que NO puede volver es lo contrario —dar por pagado lo que no lo
       * está— y para eso basta con que ninguna de las dos ramas adivine.
       */
      return data.paymentVerifiedAt || data.paymentIntent === 'prepaid'
        ? 'Tu pedido ya está listo. Pásalo a recoger en el local.'
        : 'Tu pedido ya está listo. Pásalo a recoger en el local y pagas ahí.'
    }
    return data.paymentIntent === 'pending_cash'
      ? 'Tu pedido ya salió del restaurante. Ten listo tu pago.'
      : 'Tu pedido ya salió del restaurante y va en camino.'
  }

  if (data.paymentIntent === 'prepaid') {
    // Solo en `pending_acceptance` se ofrece cancelar, y el mensaje lo dice: es
    // la única fase del prepago sin dinero de por medio (`0169`). En
    // `validando` sin comprobante la frase es la misma sin esa última parte,
    // porque ahí la RPC ya no deja — prometerlo sería mandar al cliente contra
    // un botón que no existe.
    if (data.status === 'pending_acceptance') {
      return 'El restaurante confirmará disponibilidad para que puedas realizar el pago. Aún puedes cancelarlo.'
    }
    if (data.status === 'validando' && !data.proofUrl) {
      return 'El restaurante confirmará disponibilidad para que puedas realizar el pago.'
    }
    if (data.status === 'awaiting_payment') {
      return 'Realiza tu pago por Yape/Plin y sube tu comprobante para iniciar la preparación.'
    }
    if (data.status === 'validando' && data.proofUrl) {
      return 'Tu comprobante está en revisión por el restaurante.'
    }
    return 'Tu pedido ya está en preparación y no puede cancelarse.'
  }

  // Contraentrega en revisión. Antes caía al mensaje genérico de abajo, que
  // afirmaba dos cosas falsas: que estaba en preparación (está en `validando`)
  // y que no podía cancelarse (cancel_customer_order SÍ admite `validando`
  // para no-prepago, 0046:25-27).
  //
  // Tampoco anuncia ya una llamada. El estado sigue existiendo y la cajera sigue
  // resolviéndolo desde su panel; lo que se retira es la promesa de que el
  // teléfono va a sonar, que no se cumple para la mayoría.
  if (data.status === 'validando') {
    return 'Estamos confirmando tu pedido antes de mandarlo a cocina. Aún puedes cancelarlo.'
  }
  if (data.status === 'pending_acceptance') {
    return 'El restaurante está confirmando tu pedido. Aún puedes cancelarlo.'
  }

  return 'Tu pedido ya está en preparación y no puede cancelarse.'
}

/**
 * La ventana de cancelación del cliente es ANTES de la confirmación del negocio
 * (DECISIONS §5). Se basa en el estado crudo, no en el bucket "recibido" (que ya
 * incluye `confirmed`), para no ofrecer cancelar un pedido ya confirmado.
 *
 * El prepago se corta antes que el efectivo, y por eso la condición no es
 * simétrica: solo en `pending_acceptance`. En ese estado el negocio aún está
 * confirmando disponibilidad y el cliente no ha abierto su billetera, así que
 * cancelar no deja dinero en el aire. En `validando` sí lo dejaría: ahí ya hay
 * una captura de Yape subida, y la devolución de un prepago la resuelve soporte,
 * no un botón (`0046`, afinado en `0169`).
 *
 * **Tiene que decir lo mismo que `cancel_customer_order`.** Si aquí se ofrece
 * más de lo que la RPC permite, el botón aparece y la cancelación falla con un
 * error; si se ofrece menos, hay clientes atrapados sin saber que podían salir.
 */
export function isCancellable(data: Tracking, ownedId: string | null): boolean {
  if (!ownedId) return false
  if (data.paymentIntent === 'prepaid') return data.status === 'pending_acceptance'
  return data.status === 'validando' || data.status === 'pending_acceptance'
}
