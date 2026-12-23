// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enqueue, getOptimistic, paintedStatus, peekAll, remove, takePlace } from '../offline-queue'
import { bindSessionOwner } from '../session-scope'

const queued = (orderId: string, key: string, action = 'pickup', ts = takePlace()) => ({
  key,
  orderId,
  action,
  params: {},
  ts,
  ownerId: 'driver-a',
})

beforeEach(() => {
  localStorage.clear()
  bindSessionOwner('driver-a')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('el optimista sale de la cola', () => {
  it('nunca queda uno sin transición detrás: al quitarla, el pedido vuelve a verse como está en el servidor', () => {
    // El caso real: se encoló, el item se descartó y el optimista quedó pegado. El pedido desaparecía del board y nadie
    // lo podía tomar.
    enqueue(queued('ord-1', 'k1'))
    enqueue(queued('ord-2', 'k2', 'deliver'))
    expect(getOptimistic()).toEqual({ 'ord-1': 'picked_up', 'ord-2': 'delivered' })
    remove('k1')
    expect(getOptimistic()).toEqual({ 'ord-2': 'delivered' })
  })

  it('con varios pasos del mismo pedido manda el último, y uno sin estado propio no lo tapa', () => {
    enqueue(queued('ord-1', 'k1', 'pickup'))
    enqueue(queued('ord-1', 'k2', 'arrived_customer'))
    expect(getOptimistic()).toEqual({ 'ord-1': 'picked_up' })
    enqueue(queued('ord-1', 'k3', 'deliver'))
    expect(getOptimistic()).toEqual({ 'ord-1': 'delivered' })
  })

  it('sin nada guardado no inventa trabajo', () => {
    expect(getOptimistic()).toEqual({})
  })
})

describe('el optimista nunca hace retroceder el pedido', () => {
  it.each([
    ['picked_up', undefined, 'picked_up'],
    ['waiting_at_restaurant', 'picked_up', 'picked_up'],
    // Se perdió la respuesta del recojo y ya se entregó: pintarlo «recogido» pediría cobrar otra vez.
    ['delivered', 'picked_up', 'delivered'],
    ['picked_up', 'cancelled', 'cancelled'],
    // Lo cerrado en el servidor está cerrado: ni «recogido» uno cancelado, ni «cancelado» uno entregado.
    ['cancelled', 'picked_up', 'cancelled'],
    ['cancelled', 'delivered', 'cancelled'],
    ['delivered', 'cancelled', 'delivered'],
  ])('en el servidor %s, pendiente %s: se pinta %s', (real, optimistic, pintado) => {
    expect(paintedStatus(real, optimistic)).toBe(pintado)
  })
})

describe('la cola conserva el orden en que se tocó', () => {
  it('aunque el reloj del teléfono se atrase entre dos pasos', () => {
    enqueue(queued('ord-1', 'k1', 'pickup'))
    const ahora = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => ahora - 60 * 60_000)
    enqueue(queued('ord-1', 'k2', 'deliver'))
    expect(peekAll().map((i) => i.action)).toEqual(['pickup', 'deliver'])
  })
})
