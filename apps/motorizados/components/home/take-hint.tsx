/**
 * El pie de cada tarjeta de «En espera» que se puede tomar: el gesto, escrito (texto aprobado por Jesús, 2026-12-26).
 * La sacudida de la primera tarjeta sale una vez por sesión y no dice qué hacer. No va en la tarjeta bloqueada, que no
 * cede al dedo y ya dice por qué.
 */
export function TakeHint() {
  return (
    <p className="mt-3 border-t border-ink/10 pt-2.5 text-center text-body font-bold text-emerald-800">
      Desliza → para tomar
    </p>
  )
}
