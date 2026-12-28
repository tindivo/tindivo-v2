import type { DISTANCE_BANDS } from '@tindivo/contracts'

/** Soles -> céntimos enteros: la suma no arrastra error de coma flotante. */
export const cents = (soles: number): number => Math.round(soles * 100)

/**
 * Céntimos de una tarifa tal como los guarda `orders.delivery_fee` (`numeric(10,2)`): redondeo decimal, la mitad hacia
 * afuera. `cents` no sirve aquí: `1.005 * 100` es 100.49999… en JavaScript y daría 1.00 donde la base guarda 1.01 (C1C-002).
 * `text` es el valor sin pasar por `JSON.parse`, que pierde dígitos; si no es un decimal simple, se usa el número.
 */
const storedCents = (value: number, text?: string | null): number => {
  const decimal = /^([+-]?)(\d*)\.?(\d*)$/
  const plain = text?.trim() ?? ''
  const m = decimal.exec(/\d/.test(plain) && decimal.test(plain) ? plain : String(value))
  if (!m) return cents(value)
  const [, sign, whole = '', fraction = ''] = m
  const digits = fraction.padEnd(3, '0')
  const total = Number(`${whole}${digits.slice(0, 2)}`) + (digits.charAt(2) >= '5' ? 1 : 0)
  return sign === '-' ? 0 - total : total
}

export type DeliveryBand = (typeof DISTANCE_BANDS)[number]

export interface NominalDeliveryFee {
  /** La tarifa nominal del envío, en céntimos, antes de promociones. Siempre finita. */
  cents: number
  /**
   * `true` solo si TODO lo que se leyó para calcularla es un número JSON finito ordinario o
   * está ausente / es `null` (el respaldo documentado). `false` si la configuración está
   * PRESENTE pero es otra cosa (cadena, aunque parezca un número; booleano; objeto; número
   * que desborda; `delivery_bands` que no es un objeto): entonces `cents` es un respaldo de
   * PINTADO y quien quiera RECHAZAR con él no debe; decide `create_customer_order`, que
   * convierte a su manera (`numeric`) y puede aceptar, rechazar o fallar donde JavaScript
   * no lo sabe.
   */
  reliable: boolean
}

/**
 * ¿Es un número JSON finito ordinario? Es la ÚNICA condición con la que la guardia HTTP del
 * umbral puede rechazar (403). Las cadenas no cuentan aunque parezcan números (`"80"`,
 * `"1e309"`): JavaScript y PostgreSQL las convierten distinto. `NaN` e `Infinity` tampoco
 * (un `1e309` escrito como número JSON llega aquí como `Infinity`).
 */
export const isPlainNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v)

/** El mayor importe que cabe en `numeric(10,2)` y que el contrato escribe con dos decimales. */
export const MAX_MONEY = 99999999.99

/** `numeric(10,2)` redondea al guardar: SQL acepta hasta antes de 99999999.995 (se pinta igual que develop). */
const MAX_PAINTABLE = 99999999.995

/**
 * Un número ordinario que además SQL y JavaScript comparan igual: cabe en `numeric(10,2)`
 * (la columna donde se guarda la tarifa; más grande, el insert falla y la RPC responde 500) y
 * son céntimos COMPLETOS (JavaScript compara en céntimos redondeados; SQL, el valor exacto).
 * Sin tolerancia: `Math.round(v * 100) / 100 === v` solo se cumple si `v` es el `double` más
 * cercano a un valor de dos decimales (la división correctamente redondeada devuelve ese mismo
 * `double`), así que `49.990000001` o `49.999999999` quedan fuera (CAX-009).
 * Es lo que exige la guardia HTTP para rechazar con el umbral o con una tarifa.
 */
export const isMoneyNumber = (v: unknown): v is number =>
  isPlainNumber(v) && Math.abs(v) <= MAX_MONEY && Math.round(v * 100) / 100 === v

/**
 * ¿El TEXTO de un número JSON (`value::text` de PostgreSQL, que conserva todos sus dígitos) tiene
 * céntimos completos? JavaScript lee `79.99999999999999999` como 80, pero PostgreSQL lo compara
 * exacto: con el `double` ya redondeado no se puede saber (CAX-012), hace falta el texto crudo.
 */
export const isExactCentsText = (t: unknown): boolean =>
  typeof t === 'string' && /^-?\d+(\.\d{1,2})?$/.test(t)

/**
 * Solo para PINTAR (nunca para rechazar): el número que un valor presente daba en la cotización
 * antes de este cierre (`Number(valor)`; un número JSON con fracción de céntimo, como `16.005`, también se pinta tal cual: también `"0x10"`, que SQL convierte igual a 16, CAX-007),
 * o `NaN` si la cadena está en blanco, no es un número finito o su valor no cabe en
 * `numeric(10,2)`: con `"1e308"` los céntimos serían `Infinity` y el importe no tendría el formato
 * decimal del contrato (CAX-008). `NaN` manda al respaldo.
 */
const paintable = (v: unknown): number => {
  if (typeof v === 'number')
    return Number.isFinite(v) && Math.abs(v) < MAX_PAINTABLE ? v : Number.NaN
  if (typeof v !== 'string' || v.trim() === '') return Number.NaN
  const n = Number(v)
  return Number.isFinite(n) && Math.abs(n) < MAX_PAINTABLE ? n : Number.NaN
}

/**
 * La tarifa nominal del envío. Mismo orden que `create_customer_order` (0283:233): la tarifa
 * de la banda en `app_settings.delivery_bands`, luego la tarifa del negocio y por último
 * S/ 2.00. Solo la clave AUSENTE o `null` cae al respaldo con `reliable: true`. Un valor
 * presente que no es un número ordinario se pinta como antes (una cadena numérica finita da
 * su valor; lo demás, el respaldo) pero queda `reliable: false`. Es la única copia en
 * TypeScript: la usan la cotización y la guardia del umbral de la creación (DES-5).
 */
export function nominalDeliveryFee(
  band: DeliveryBand,
  bandsSetting: unknown,
  businessDeliveryFee: number | string | null,
  /**
   * El texto crudo de la tarifa de ESTA banda (`value->>banda` de PostgreSQL, sin pasar por `JSON.parse`).
   * Si se pasa, un número con más dígitos que céntimos no es fiable (CAX-012). `undefined`: no se comprueba.
   */
  rawBandValueText?: string | null,
): NominalDeliveryFee {
  let reliable = true
  let fromBands = Number.NaN
  let bandText: string | null | undefined
  if (bandsSetting !== null && bandsSetting !== undefined) {
    if (typeof bandsSetting !== 'object' || Array.isArray(bandsSetting)) {
      reliable = false
    } else {
      const raw = (bandsSetting as Record<string, unknown>)[band]
      if (raw !== null && raw !== undefined) {
        bandText = typeof raw === 'string' ? raw : rawBandValueText
        if (isMoneyNumber(raw)) {
          fromBands = raw
          if (rawBandValueText !== undefined && !isExactCentsText(rawBandValueText))
            reliable = false
        } else {
          reliable = false
          fromBands = paintable(raw)
        }
      }
    }
  }
  let fee = fromBands
  if (!Number.isFinite(fee)) {
    bandText = undefined
    if (businessDeliveryFee === null || businessDeliveryFee === undefined) fee = 2
    else if (isMoneyNumber(businessDeliveryFee)) fee = businessDeliveryFee
    else {
      reliable = false
      const text = paintable(businessDeliveryFee)
      fee = Number.isFinite(text) ? text : 2
    }
  }
  return { cents: storedCents(fee, bandText), reliable }
}
