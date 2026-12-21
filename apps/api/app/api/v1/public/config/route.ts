import {
  prepayTimersFrom,
  WAIT_TIMER_TEXT_COLUMNS,
  waitTimerTextsOf,
} from '@tindivo/backend/ordering'
import { corsHeaders, handleOptions } from '@/lib/http/cors'
import { handleError, ok } from '@/lib/http/problem'
import { getRequestId } from '@/lib/http/request-id'
import { toMoneyText } from '@/lib/mappers/money-text'
import { toWhatsappDigits } from '@/lib/mappers/whatsapp-digits'
import { createServiceClient } from '@/lib/supabase/service'

export const dynamic = 'force-dynamic'

/** Cambia rara vez (lo edita el admin): la CDN la sirve 1 min y revalida 5 sin que nadie espere. */
const CACHE = 'public, s-maxage=60, stale-while-revalidate=300'

export function OPTIONS(req: Request): Response {
  return handleOptions(req)
}

/**
 * Las claves de `app_settings` que esta ruta publica. Son un SUBCONJUNTO del
 * whitelist de la policy `as_public_read`: lo que la web ya leía sin sesión.
 * Se lee con service role y esta lista explícita (como `GET /config`), de modo
 * que añadir una clave secreta a la tabla nunca la publica sola.
 */
const PUBLIC_KEYS = [
  'coverage',
  'coverage_polygon',
  'location_validation',
  'delivery_bands',
  'prepay_threshold',
  'max_cash_bill',
  'max_change',
  'timers',
  'support_whatsapp',
] as const

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() === '' ? Number.NaN : Number(v)
  return typeof v === 'boolean' || v === null || !Number.isFinite(n) ? null : n
}

/** Toma `keys` de `v` como números; si falta alguno, el bloque entero es `null`. */
function numbers<K extends string>(v: unknown, keys: readonly K[]): Record<K, number> | null {
  if (!isObj(v)) return null
  const out = {} as Record<K, number>
  for (const k of keys) {
    const n = num(v[k])
    if (n === null) return null
    out[k] = n
  }
  return out
}

/**
 * GET /public/config: cobertura, bandas de envío, umbral de prepago, topes de
 * efectivo, plazos del prepago y el WhatsApp de soporte. Sin sesión. NO es `GET /config` (compatibilidad de versión, MV3).
 * Un bloque ausente o malformado sale `null`: la app decide su respaldo.
 */
export async function GET(req: Request): Promise<Response> {
  const requestId = getRequestId(req)
  try {
    const { data, error } = await createServiceClient()
      .from('app_settings')
      // Los plazos de `timers`, además, como el texto de `->>` que lee el cron (en las demás filas salen null).
      .select(`key,value,${WAIT_TIMER_TEXT_COLUMNS}`)
      .in('key', [...PUBLIC_KEYS])
    if (error) throw new Error(error.message)
    const s: Record<string, unknown> = {}
    let timerRow: unknown = null
    for (const row of data ?? []) {
      s[row.key] = row.value
      if (row.key === 'timers') timerRow = row
    }

    const poly = isObj(s.coverage_polygon) ? s.coverage_polygon.polygon : null
    const points = Array.isArray(poly) ? poly.map((p) => numbers(p, ['lat', 'lng'] as const)) : null
    const coveragePolygon = points && points.every((p) => p !== null) ? points : null

    // De `timers` solo salen los dos plazos del prepago, enteros y positivos, leídos como el cron
    // `cancel_expired_prepay_orders` (0287): sus respaldos si falta la fila o la clave, y `null` si el cron
    // abortaría por una clave que `::int` no lee (no hay plazo que la app pueda contar).
    const prepayTimers = prepayTimersFrom(timerRow === null ? null : waitTimerTextsOf(timerRow))

    const bands = isObj(s.delivery_bands)
      ? { near: toMoneyText(s.delivery_bands.near), far: toMoneyText(s.delivery_bands.far) }
      : null

    return ok(
      {
        coverage: numbers(s.coverage, ['centerLat', 'centerLng', 'radiusKm'] as const),
        coveragePolygon,
        locationValidation: numbers(s.location_validation, [
          'timeoutMs',
          'maxAccuracyM',
          'normalRadiusKm',
          'warningRadiusKm',
        ] as const),
        deliveryBands: bands?.near && bands.far ? { near: bands.near, far: bands.far } : null,
        prepayThreshold: toMoneyText(s.prepay_threshold),
        maxCashBill: toMoneyText(s.max_cash_bill),
        maxChange: toMoneyText(s.max_change),
        prepayTimers,
        // Solo dígitos, para `https://wa.me/<número>`; `null` si falta o no tiene forma de número.
        supportWhatsapp: toWhatsappDigits(s.support_whatsapp),
      },
      { headers: { ...corsHeaders(req), 'Cache-Control': CACHE } },
    )
  } catch (err) {
    return handleError(err, requestId, req)
  }
}
