/**
 * GET /customer/orders/{id}/prepay-info: `totalText` se suma desde el texto decimal de la base (`numeric::text`),
 * nunca desde el número que PostgREST entrega ya parseado (CAX-B-003). Si alguien vuelve a pasar
 * `order.order_amount`, `prepayTotalText` lanza y esta prueba falla. Sin base: el cliente de servicio y la
 * autenticación se simulan.
 */
import { describe, expect, it, vi } from 'vitest'

const USER = '11111111-1111-4111-8111-111111111111'
const ORDER = '22222222-2222-4222-8222-222222222222'
const selects: Record<string, string[]> = {}

/** El pedido como lo da PostgREST: el número (ya flotante) y, aparte, el texto exacto que pide la ruta. */
const ORDER_ROW = {
  order_amount: 12.35,
  delivery_fee: 2,
  order_amount_text: '12.35',
  delivery_fee_text: '2.00',
  business_id: '33333333-3333-4333-8333-333333333333',
  customer_user_id: USER,
  status: 'awaiting_payment',
  comprobante_prepago_url: null,
  proof_attempt: 0,
  updated_at: '2026-12-20T15:00:00+00:00',
  payment_intent: 'prepaid',
  delivery_method: 'delivery',
  payment_proof_status: null,
  payment_verified_at: null,
}

vi.mock('@/lib/http/auth', () => ({ requireRole: async () => ({ user: { id: USER } }) }))
vi.mock('@/lib/supabase/service', () => ({
  createServiceClient: () => ({
    from(table: string) {
      const result =
        table === 'orders'
          ? { data: ORDER_ROW, error: null }
          : table === 'businesses'
            ? { data: { name: 'La Florencia', yape_number: null, plin_number: null }, error: null }
            : { data: [], error: null }
      const builder = {
        select: (columns: string) => {
          selects[table] = [...(selects[table] ?? []), columns]
          return builder
        },
        eq: () => builder,
        maybeSingle: async () => result,
        single: async () => result,
        // biome-ignore lint/suspicious/noThenProperty: imita la consulta de PostgREST, que se espera con `await`.
        then: (resolve: (r: unknown) => unknown) => resolve(result),
      }
      return builder
    },
  }),
}))

import { GET } from '../../app/api/v1/customer/orders/[id]/prepay-info/route'

describe('prepay-info · totalText desde el texto de la base', () => {
  it('pide los importes como `::text` y suma ese texto', async () => {
    const res = await GET(
      new Request(`http://localhost/api/v1/customer/orders/${ORDER}/prepay-info`),
      {
        params: Promise.resolve({ id: ORDER }),
      },
    )
    expect(res.status).toBe(200)
    const { data } = await res.json()
    expect(data.totalText).toBe('14.35')
    expect(data.currency).toBe('PEN')
    const columns = selects.orders?.[0]?.split(',') ?? []
    expect(columns).toContain('order_amount_text:order_amount::text')
    expect(columns).toContain('delivery_fee_text:delivery_fee::text')
  })
})
