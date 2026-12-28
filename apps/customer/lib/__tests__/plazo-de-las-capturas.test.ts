import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Las dos páginas de esta web que dicen qué pasa con las capturas repiten la frase de la política (Jesús, 2026-12-28).
const raiz = resolve(__dirname, '../../../..')
const leer = (ruta: string) => readFileSync(resolve(raiz, ruta), 'utf8').replace(/\s+/g, ' ')

describe('el plazo de las capturas al borrar la cuenta', () => {
  const frase = leer('packages/legal/content/privacidad.md').match(
    /Las capturas de tus pagos se borran .*? y las borramos 90 días después\./,
  )?.[0]

  it.each(['borrar-cuenta', 'privacidad'])('/%s repite la frase de la política', (pagina) => {
    expect(frase).toBeTruthy()
    const texto = leer(`apps/customer/app/${pagina}/page.tsx`)
    expect(texto).toContain(frase)
    expect(texto).not.toContain('necesite para su caja')
  })
})
