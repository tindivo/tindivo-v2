// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

/** La pregunta tal como la enseña el formulario. Lo que hace cada respuesta: `una-intencion-un-pedido.test.tsx`. */

const { answer, estado } = vi.hoisted(() => ({ answer: vi.fn(), estado: { isAsking: true } }))
vi.mock('../../hooks/use-create-order', () => ({
  useCreateOrder: () => ({
    submit: () => {},
    busy: false,
    error: null,
    isAsking: estado.isAsking,
    answer,
  }),
}))
vi.mock('../../hooks/use-address-lookup', () => ({
  useAddressLookup: () => ({ state: { status: 'idle' } }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => {} }) }))

const { NuevoForm } = await import('../nuevo-form')

beforeEach(() => {
  answer.mockReset()
  estado.isAsking = true
  // jsdom no calcula cajas, y el ciclo del Tab salta lo que no se ve.
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
    configurable: true,
    get() {
      return document.body
    },
  })
})
afterEach(cleanup)

const caja = () => screen.getByRole('alertdialog', { name: 'Tu envío anterior no entró.' })

it('un lector la anuncia entera, y cada botón contesta lo suyo', () => {
  render(<NuevoForm />)
  const describe = caja().getAttribute('aria-describedby') ?? ''
  expect(document.getElementById(describe)?.textContent).toBe(
    '¿Es el mismo pedido corregido o es otro?',
  )
  expect(caja().getAttribute('aria-modal')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Es el mismo' }))
  fireEvent.click(screen.getByRole('button', { name: 'Es otro' }))
  expect(answer.mock.calls).toEqual([[true], [false]])
})

it('ni Escape ni tocar fuera la cierran ni la contestan', () => {
  render(<NuevoForm />)
  fireEvent.keyDown(document, { key: 'Escape' })
  const fondo = caja().parentElement
  if (!fondo) throw new Error('sin fondo')
  fireEvent.mouseDown(fondo)
  fireEvent.click(fondo)
  expect(caja()).toBeTruthy()
  expect(answer).not.toHaveBeenCalled()
})

it('el foco entra en la caja, no en un botón, y el Tab no sale a la página de detrás', async () => {
  render(<NuevoForm />)
  await waitFor(() => expect(document.activeElement).toBe(caja()))
  const mismo = screen.getByRole('button', { name: 'Es el mismo' })
  const otro = screen.getByRole('button', { name: 'Es otro' })
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(otro)
  fireEvent.keyDown(document, { key: 'Tab' })
  expect(document.activeElement).toBe(mismo)
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(otro)
})

it('sin nada que preguntar no está (control)', () => {
  estado.isAsking = false
  render(<NuevoForm />)
  expect(screen.queryByRole('alertdialog')).toBeNull()
})
