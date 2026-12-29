---
canvas: [Seguimiento-aceptacion]
requisitos: [CUS-TRK-019, CUS-TRK-005, CUS-TRK-006, CUS-TRK-002, CUS-TRK-014, CUS-TRK-023]
operaciones: [getCustomerOrder, cancelOrder, getPublicConfig]
textos: []
tokens: []
codigo:
  web: [apps/customer/features/tracking/components/tracking-countdown.tsx, apps/customer/features/tracking/components/tracking-cancel-row.tsx]
  android: [apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/OrderDetailScreen.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/OrderDetailViewModel.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/OrderCancelViews.kt]
  ios: []
---

# Esperando que el negocio acepte

| | |
|---|---|
| **Tarea de la persona** | Saber que su pedido llegó al negocio, cuánto tarda en responder y qué puede hacer mientras espera: cancelar o pedir ayuda. |
| **Se llega desde** | El pedido recién creado en el checkout (esta pantalla reemplaza a la de «pedido confirmado») · «Ver pedido» del Inicio · `mis-pedidos/mis-pedidos` · una notificación. |
| **Se sale hacia** | El negocio acepta: `seguimiento/seguimiento`. El plazo vence o el negocio rechaza: el pedido cancelado, con su motivo (CUS-TRK-015). «Ver resumen del pedido»: el detalle. «Cancelar pedido»: confirmación y cancelado. «Ayuda con este pedido»: WhatsApp de soporte (capacidad `soporte`). Volver: el Inicio. |

Es el primer estado del seguimiento: no hay pantalla intermedia entre el checkout y esta. A qué número pagar no se muestra aquí; aparece dentro del seguimiento cuando el negocio acepta (capacidad `pagos`). Sí se dice qué método se eligió (Jesús, 2026-12-29); decir también cuánto es forma parte del rediseño delegado, pendiente de su visto bueno.

## Contenido, de arriba abajo

Como está en Android desde el 2026-12-29 (rediseño delegado por Jesús, pendiente de su visto bueno; mientras, Android sigue esto y no el tablero).

1. Cabecera: volver · el negocio · «#TDV-K7M3PQ2A» (CUS-ORD-007).
2. Una tarjeta con la ilustración del negocio y, debajo:
   - Qué pasa, que es lo que manda: «Esperando que el restaurante acepte» o «El restaurante está revisando tu pedido».
   - Cuánto queda, debajo y más chico: «Quedan 6:40» y, al lado, «de 8 min», que baja entero si no cabe (CUS-TRK-005, CA-TRK-06, DA-25).
   - Una sola línea de apoyo: qué pasa si no responde a tiempo o, en un prepago, que todavía no pague.
   - Progreso en cuatro etapas, con la primera activa (CUS-TRK-002).
   - Cómo eligió pagar y cuánto: «Efectivo · Pagas con S/ 100.00 · vuelto S/ 42.50», «Yape o Plin» o «Yape o Plin por adelantado». Con
     un pago mixto o que la app no conoce, la fila no sale.
3. «Cancelar pedido», pequeño y en rojo suave, y hasta cuándo se puede sin costo (CUS-TRK-006).
4. El resumen: «Tu pedido», «Pago» y «Entrega», como en `seguimiento/seguimiento`, pero sin el método en «Pago»: mientras se espera, ya está arriba.
5. «Ayuda con este pedido».

## Estados

| Estado | Qué se ve | Requisito o CA |
|---|---|---|
| Esperando | Lo anterior, con la cuenta atrás | CUS-TRK-019, CA-TRK-06 |
| Menos de un tercio del plazo | La cuenta atrás en rojo, con tope de 3 minutos | CUS-TRK-005, CA-TRK-05 |
| Plazo vencido sin respuesta | «Confirmando…» hasta que el servidor resuelva; después el pedido se cancela y se explica el motivo | CUS-TRK-005, CUS-TRK-015 |
| Cancelar | «¿Cancelar tu pedido?» · «Sí, cancelar pedido» / «No, mantener pedido», solo mientras el servidor lo permita | CUS-TRK-006, CA-TRK-01 |
| El negocio acepta | Pasa a `seguimiento/seguimiento`, sigue en «Recibido» con otro titular y aparece el bloque de pago de `pagos` | CUS-TRK-020, CA-TRK-07 |
| Cliente sin historial (`validando`) | «El restaurante está revisando tu pedido», con su cuenta atrás. No se anuncia ninguna llamada: el cajero ya no valida llamando (Jesús, 2026-12-29) | CUS-TRK-005, CUS-CHK-027 |
| Sin conexión | Se conserva lo último mostrado y se sigue consultando | CUS-TRK-014, CA-TRK-13 |
| Pedido de otra cuenta | «No puedes abrir este pedido» · «Mis pedidos» / «Entrar con otra cuenta» | CUS-TRK-023, CA-TRK-09 |

## Movimiento

La ilustración entra con fundido de 200 ms y el reloj corre en vivo. Con «reducir movimiento», sin animaciones.

## Pendiente

- **DA-25, abierta:** si se enseña el plazo completo, lo que queda o los dos, y con qué texto. Hoy Android enseña los dos en una
  línea, «Quedan 6:40» y «de 8 min» (rediseño delegado, pendiente del visto bueno de Jesús).
- El visto bueno de Jesús a esta pantalla: de ella solo decidió que se diga el método y que no se anuncie ninguna llamada.
