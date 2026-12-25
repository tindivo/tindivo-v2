export type Modo = 'apagar' | 'revertir' | 'recuperar' | 'encender'
export function armar(
  modo: Modo,
  raiz?: string,
  revisadas?: string[],
  recuperada?: string,
): string
