import { beforeEach, describe, expect, it, vi } from 'vitest'

// Un localStorage de mentira: lo que se comprueba es qué sobrevive a una recarga.
const guardado = new Map<string, string>()
vi.stubGlobal('window', {
  localStorage: {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => void guardado.set(k, v),
    removeItem: (k: string) => void guardado.delete(k),
  },
})
const { useCart } = await import('../cart')

const CLAVE = 'tindivo-cart-v1'
const LINEA = {
  itemId: 'i1',
  name: 'Pollo',
  unitPrice: 45,
  quantity: 1,
  modifiers: [],
  note: null,
  hue: 0,
  imageUrl: null,
}
const elegido = () => useCart.getState().paymentChoice

beforeEach(() => {
  useCart.getState().clear()
  useCart.getState().addLine('n1', 'Negocio 1', LINEA)
})

describe('paymentChoice', () => {
  it('es null hasta que el cliente toca algo', () => {
    expect(elegido()).toBeNull()
  })

  it('sobrevive a añadir otro plato y a recargar', async () => {
    useCart.getState().setPaymentChoice({ intent: 'pending_yape' })
    useCart.getState().addLine('n1', 'Negocio 1', { ...LINEA, itemId: 'i2' })
    expect(elegido()?.intent).toBe('pending_yape')

    const antes = guardado.get(CLAVE) as string
    useCart.getState().clear()
    guardado.set(CLAVE, antes)
    await useCart.persist.rehydrate()
    expect(elegido()).toEqual({ intent: 'pending_yape', cash: 'exact', cashCustom: '' })
  })

  it('guarda el billete sin perder el método', () => {
    useCart.getState().setPaymentChoice({ intent: 'pending_cash' })
    useCart.getState().setPaymentChoice({ cash: '100' })
    expect(elegido()).toEqual({ intent: 'pending_cash', cash: '100', cashCustom: '' })
  })

  it('no pasa a otro pedido: ni al vaciar, ni al cambiar de negocio, ni al volver a pedir', () => {
    const elegir = () => useCart.getState().setPaymentChoice({ intent: 'prepaid' })
    elegir()
    useCart.getState().clear()
    expect(elegido()).toBeNull()

    useCart.getState().addLine('n1', 'Negocio 1', LINEA)
    elegir()
    useCart.getState().addLine('n2', 'Negocio 2', LINEA)
    expect(elegido()).toBeNull()

    elegir()
    useCart.getState().replace('n2', 'Negocio 2', [LINEA])
    expect(elegido()).toBeNull()
  })

  it.each([
    ['una bolsa de antes de este cambio', undefined],
    ['un texto suelto', 'yape'],
    ['un pago que no es del cliente', { intent: 'pending_mixed', cash: 'exact', cashCustom: '' }],
    ['un billete que no existe', { intent: 'pending_cash', cash: '200', cashCustom: '' }],
    ['un monto que falta', { intent: 'pending_cash', cash: 'custom' }],
  ])('descarta %s', async (_, malo) => {
    const o = JSON.parse(guardado.get(CLAVE) as string)
    o.state.paymentChoice = malo
    guardado.set(CLAVE, JSON.stringify(o))
    await useCart.persist.rehydrate()
    expect(elegido()).toBeNull()
    expect(useCart.getState().lines).toHaveLength(1)
  })
})
