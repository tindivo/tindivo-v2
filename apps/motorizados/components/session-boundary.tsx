'use client'

import { Fragment, type ReactNode, useSyncExternalStore } from 'react'
import { sessionAccount, subscribeSessionScope } from '@/lib/session-scope'

/**
 * OTRA CUENTA, OTRA APP (D-005, causa raíz de las tres rondas de Codex).
 *
 * En el mismo navegador se puede pasar de A a B sin pasar por «sin sesión»: el layout de `(driver)` solo distinguía
 * «con sesión» de «sin sesión», así que todo lo de A seguía montado —estado, efectos, suscripciones, hojas abiertas—
 * y cada ronda encontraba un camino nuevo por el que algo de A llegaba a B.
 *
 * Aquí el subárbol entero lleva como llave la cuenta (`sessionAccount`): cuando la de A deja de estar, se desmonta
 * todo lo de A y se monta limpio para quien entre. Las lecturas que A dejó en vuelo responden a componentes que ya no
 * existen. Los stores que viven fuera de React se vacían en el mismo cambio (`subscribeAccountChange`), y las guardas
 * por época y la identidad fijada al tocar se quedan: un gesto de A puede terminar en una vista que ya estaba montada.
 *
 * La llave no cambia en el primer `null`→A del arranque: eso no es otra cuenta, es saber de quién era la sesión.
 */
export function SessionBoundary({ children }: { children: ReactNode }) {
  const account = useSyncExternalStore(subscribeSessionScope, sessionAccount, () => 0)
  return <Fragment key={account}>{children}</Fragment>
}
