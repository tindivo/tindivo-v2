import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  DeliveryPaymentConfirmationSchema,
  DeliveryPaymentRejectionSchema,
  DeliveryPaymentRejectRequestSchema,
  DriverPaymentProofSchema,
} from '../delivery-payment'

/**
 * CAX-B-002: `paymentProofStatus` es un enum de RESPUESTA y va abierto (estándar API-3, `openEnum`): una app
 * instalada que valide con el contrato no rechaza un estado nuevo, lo trata como desconocido. Las peticiones siguen
 * cerradas.
 */
const RESPONSES = [
  {
    name: 'confirmación',
    schema: DeliveryPaymentConfirmationSchema,
    body: { id: 'o1', status: 'confirmed', paymentVerifiedAt: '2026-12-20T15:00:00.000Z' },
  },
  {
    name: 'rechazo',
    schema: DeliveryPaymentRejectionSchema,
    body: { id: 'o1', status: 'confirmed', attempt: 1, attemptsLeft: 1 },
  },
  {
    name: 'visor del motorizado',
    schema: DriverPaymentProofSchema,
    body: { url: 'https://example.test/x', expiresInSeconds: 120 },
  },
] as const

describe('CAX-B-002 paymentProofStatus abierto en las respuestas del pago único', () => {
  for (const { name, schema, body } of RESPONSES) {
    it(`${name}: acepta y conserva un estado que esta versión no conoce`, () => {
      const parsed = schema.safeParse({ ...body, paymentProofStatus: 'en_disputa' })
      expect(parsed.success).toBe(true)
      expect(parsed.data?.paymentProofStatus).toBe('en_disputa')
    })

    it(`${name}: sigue aceptando los estados conocidos`, () => {
      for (const status of ['pending', 'verified', 'rejected']) {
        expect(schema.parse({ ...body, paymentProofStatus: status }).paymentProofStatus).toBe(
          status,
        )
      }
    })

    it(`${name}: se documenta como texto con los valores conocidos, no como enum cerrado`, () => {
      const json = z.toJSONSchema(schema) as {
        properties: Record<string, { type?: string; enum?: unknown; 'x-known-values'?: unknown }>
      }
      const field = json.properties.paymentProofStatus
      expect(field?.type).toBe('string')
      expect(field?.enum).toBeUndefined()
      expect(field?.['x-known-values']).toEqual(['pending', 'verified', 'rejected'])
    })
  }

  it('la petición de rechazo sigue cerrada: un motivo desconocido no pasa', () => {
    expect(
      DeliveryPaymentRejectRequestSchema.safeParse({ attempt: 1, reasonCode: 'en_disputa' })
        .success,
    ).toBe(false)
  })
})
