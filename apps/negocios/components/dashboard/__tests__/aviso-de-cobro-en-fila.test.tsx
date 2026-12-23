// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { notifyPaymentChanged } from '@/lib/payment-change-bus'
import { PaymentChangeAlertHost } from '../payment-change-alert'

/** Son avisos de dinero: si llegan dos casi a la vez, se leen los dos, uno tras otro y cada uno con su tiempo. */

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const llega = (texto: string) => act(() => notifyPaymentChanged(texto))
const pasan = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
const visible = () => screen.queryByRole('status')?.textContent ?? null

it.each([
  ['un cambio de cobro y «ya estaba registrado»', 'Cobro en efectivo', 'Ya estaba registrado'],
  ['«ya estaba registrado» y un cambio de cobro', 'Ya estaba registrado', 'Cobro en efectivo'],
  ['dos cambios de cobro', 'Pedido 1: cobro en efectivo', 'Pedido 2: cobro con Yape'],
  ['dos con el mismo texto', 'Cobro en efectivo', 'Cobro en efectivo'],
])('%s: se ven los dos, 6 s cada uno', (_caso, primero, segundo) => {
  render(<PaymentChangeAlertHost />)
  llega(primero)
  pasan(2000)
  llega(segundo)
  expect(visible()).toContain(primero)
  pasan(3900)
  expect(visible()).toContain(primero)
  pasan(200)
  expect(visible()).toContain(segundo)
  pasan(5800)
  expect(visible()).toContain(segundo)
  pasan(200)
  expect(visible()).toBeNull()
})

it('al cambiar de cuenta la fila se vacía: el panel se monta de nuevo con `key={cuenta}`', () => {
  const { rerender } = render(<PaymentChangeAlertHost key="a" />)
  llega('Primero de A')
  llega('Segundo de A')
  rerender(<PaymentChangeAlertHost key="b" />)
  expect(visible()).toBeNull()
  pasan(6100)
  expect(visible()).toBeNull()
  llega('De B')
  expect(visible()).toContain('De B')
})
