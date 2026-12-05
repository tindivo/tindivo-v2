import { describe, expect, it } from 'vitest'
import {
  courierAssignedNote,
  courierAssignedText,
  pickupReadyText,
} from '../../../../supabase/functions/send-push/customer-text.ts'

describe('aviso al cliente: motorizado asignado (OrderStatusChanged · take)', () => {
  it('con nombre: dice quién va por el pedido y dónde lo recoge', () => {
    expect(courierAssignedText('Pedro', 'Pollería Sabor')).toEqual({
      title: 'Pedro va por tu pedido',
      body: 'Lo recoge en Pollería Sabor y te lo lleva',
    })
  })

  it('sin nombre (motorizado sin full_name): no inventa uno', () => {
    expect(courierAssignedText('', 'Pollería Sabor')).toEqual({
      title: 'Un motorizado va por tu pedido',
      body: 'Lo recoge en Pollería Sabor y te lo lleva',
    })
  })

  it('un nombre solo con espacios cuenta como sin nombre', () => {
    expect(courierAssignedText('   ', 'Pollería Sabor').title).toBe(
      'Un motorizado va por tu pedido',
    )
  })
})

describe('aviso al cliente: recojo listo (OrderStatusChanged · ready con recojo)', () => {
  it('el texto de siempre, ahora fijado por prueba', () => {
    expect(pickupReadyText('Pollería Sabor')).toEqual({
      title: 'Tu pedido está listo',
      body: 'Pásalo a recoger en Pollería Sabor',
    })
  })
})

describe('nota completa del aviso de take (lo que manda send-push al cliente)', () => {
  const base = { sid: 'AB2C3D4E', driverFirstName: 'Pedro', bizName: 'Pollería Sabor' }

  it('con motorizado: tag con evento, acción y sid; ruta al pedido; sin urgencia', () => {
    expect(
      courierAssignedNote({ ...base, driverId: 'd1b2c3d4-0000-4000-8000-000000000001' }),
    ).toEqual({
      title: 'Pedro va por tu pedido',
      body: 'Lo recoge en Pollería Sabor y te lo lleva',
      tag: 'OrderStatusChanged-take-AB2C3D4E',
      url: '/pedido/AB2C3D4E',
      req: false,
    })
  })

  it('sin motorizado al despachar (lo soltó antes de que saliera el aviso): no hay aviso', () => {
    for (const driverId of [null, undefined, '']) {
      expect(courierAssignedNote({ ...base, driverId })).toBeNull()
    }
  })
})
