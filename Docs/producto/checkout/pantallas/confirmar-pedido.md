---
canvas: [Checkout, Checkout-confiable, Checkout-adelantado]
requisitos: [CUS-CHK-001, CUS-CHK-002, CUS-CHK-003, CUS-CHK-005, CUS-CHK-006, CUS-CHK-007, CUS-CHK-008, CUS-CHK-009, CUS-CHK-010, CUS-CHK-011, CUS-CHK-012, CUS-CHK-013, CUS-CHK-014, CUS-CHK-015, CUS-CHK-016, CUS-CHK-017, CUS-CHK-018, CUS-CHK-019, CUS-CHK-020, CUS-CHK-023, CUS-CHK-024, CUS-CHK-025, CUS-CHK-026, CUS-CHK-027, CUS-CHK-028, CUS-CHK-029, CUS-CRT-008, CUS-ADR-011, CUS-ADR-012, CUS-ADR-013, CUS-ADR-014, CUS-ADR-015]
operaciones: [quoteCheckout, createOrder, getClientConfig, getPublicConfig, listCustomerAddresses, createCustomerAddress, sendPhoneCode, verifyPhoneCode]
textos: []
tokens: []
codigo:
  web: [apps/customer/features/checkout/components/*.tsx]
  android: [apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutScreen.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutBagSection.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutDeliverySection.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutPaymentSection.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutCashSection.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutTotalsSection.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutBottomBar.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutNoticeViews.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/checkout/CheckoutSheets.kt]
  ios: []
---

# Confirmar pedido

> Maquetas: canvas «Tindivo app — pantallas», tableros `5 · Confirmar: confiable, efectivo`, `5b · Confiable, Yape o Plin` y `5c · No confiable: solo adelantado`. Donde la maqueta `Checkout-adelantado` dibuja «Yape o Plin al recibir» en gris, sobra: ya no existe (decisión de Jesús, 2026-11-17).

| | |
|---|---|
| **Tarea de la persona** | Revisar a dónde llega, quién recibe y cómo paga, y confirmar. Una sola acción primaria. |
| **Se llega desde** | `bolsa/bolsa` → «Continuar». Si no hay sesión o faltan datos, antes pasa por la capacidad de acceso (aún sin migrar a `Docs/producto/`). |
| **Se sale hacia** | Pedido creado: el seguimiento, **reemplazando** esta pantalla (CUS-CHK-011); mientras el negocio no acepte, `TRK-esperando-aceptacion`. Volver: la bolsa. |

- Las hojas de dirección y de celular viven dentro del checkout: `direcciones/elegir-direccion` para «Cambiar» la dirección y la hoja de verificación del celular de la capacidad de acceso. Cambiar el celular exige verificarlo de nuevo.
- Con un caso de pago sin resolver, `createOrder` devuelve un código de error y la app solo lo muestra y lleva al caso (CUS-CHK-019, capacidad `pagos`); no hay regla en el cliente.

## Contenido, de arriba abajo

1. **Barra superior (fija).** La cabecera de toda la app: volver, «Confirmar pedido» y, debajo, «[negocio] · Llega en [PLAZO] min».
   Lo primero de la pantalla es «Tu pedido»: cuántos productos, el subtotal y «Ver detalle», que abre ahí mismo los productos con sus
   opciones y notas (CUS-CHK-001).
2. **Tarjeta de entrega** (solo delivery; en recojo no existe, CUS-CHK-018, CUS-ADR-014):
   - Dirección: la línea y, debajo, «[etiqueta] · [referencia]». «Cambiar» abre la hoja de elegir dirección.
   - Quién recibe: nombre y celular. «Cambiar» abre la verificación del celular.
   - Nota para el motorizado: campo de una línea, opcional, de hasta 200 caracteres, con «Nota para el motorizado · opcional» (CUS-CHK-005). Relleno suave, sin borde oscuro (Jesús, 2026-12-29). En Android la ayuda («La verá solo el motorizado, al salir a tu dirección.») sale al escribir, para que «¿Cómo pagas?» se vea sin bajar.
3. **«¿Cómo pagas?»**: las opciones dependen de la decisión del servidor (`quoteCheckout`), nunca de la app (CUS-CHK-006, CUS-CHK-007):

   | Situación del cliente | Opciones habilitadas | Opciones en gris |
   |---|---|---|
   | **Confiable** (`trusted`) | «Efectivo» y «Yape o Plin» (con logos; «Ves el número cuando el negocio acepte»). Sin selector «Al recibir» / «Pagar ahora» | ninguna |
   | **No confiable** por faltas o riesgo (`risk_blocked`) | «Yape o Plin por adelantado» y «Pagas apenas el local acepte» | «Efectivo», con candado y el texto **una sola vez**. Android: «Por ahora no puedes elegir esta opción en este pedido.», sin atribuir faltas (Jesús, 2026-12-25). La web, congelada, no cambia: «Por ahora tus pedidos van con pago adelantado. Si crees que es un error, escríbenos.» |
   | **No confiable por monto** (total con envío sobre el umbral) | igual | motivo: «Pedido mayor a S/ [umbral]» |
   | **Sin historial con GPS en cobertura** (`no_history`) | las del confiable (pendiente de Jesús, PG-3: la cotización de hoy le ofrece tres); el pedido pasa a `validando` y la app no anuncia ninguna llamada (CUS-CHK-027). El panel del negocio todavía le pide a la cajera que llame: pendiente de Jesús | ninguna |
   | **Sin historial y sin GPS** (permiso negado o sin señal) | prepago, o llamada (regla 6 de [`antifraude.md`](../../../negocio/antifraude.md)); **nunca se le impide pedir** | «Efectivo», con el motivo una sola vez, si le toca prepago |

   - **Método propuesto (una sola regla, D-50; Jesús, 2026-12-26):** llega puesto el método del último pedido, solo si la cotización lo permite para **este** pedido. Si no lo permite o no hay pedido anterior, no se propone ninguno y el botón dice «Elige cómo pagas»; si solo se puede pagar de una forma, va esa. El **monto del efectivo nunca** se propone: la persona elige siempre con cuánto paga. Se cambia con un toque.
   - Las filas miden lo mismo elegidas o no y no se mueven al cambiar de método: lo propio del elegido (su explicación, con cuánto
     se paga o cómo funciona el adelanto) va debajo de las filas, en la misma tarjeta (rediseño delegado, pendiente
     del visto bueno de Jesús, 2026-12-29).
   - **Ubicación** (Android, delivery que se paga al recibir, antes de pedir el permiso, a quien la necesita para eso según el servidor, CA-CHK-16): al final de la sección, «Usamos tu ubicación mientras haces el pedido para saber si puedes pagar al recibir. Si no la compartes, igual puedes pedir.»
   - **Efectivo elegido:** «¿Con cuánto pagas?» con baldosas iguales, de dos en dos: «Exacto», «S/ 20», «S/ 50», «S/ 100» y «Otro», y las reglas de billete y vuelto de CUS-CHK-008. Si el vuelto de la noche es cero: «Esta noche el negocio no tiene vuelto». El chip «S/ 20» sigue como está hasta que Jesús lo decida (punto Y de `Docs/trabajo/app-cliente/decisiones-abiertas.md`).
   - **Yape o Plin:** con los logos de Yape y de Plin. No se paga aquí: el número aparece en el seguimiento cuando el negocio acepta (CUS-PAY-014).
   - **Recojo** (sin tarjeta de entrega): solo «Yape o Plin por adelantado» y la línea «Pagas por adelantado y lo preparamos apenas confirmemos el pago» (CUS-CHK-028). No hay pregunta «¿Vas al local ahora?». En Android, si el horario dice que ahora atiende, «Cierra a las [HORA]», según la hora del servidor (la del celular solo si aún no llegó).
4. **Resumen:** siempre «Subtotal S/ [SUBTOTAL]», «Envío S/ [ENVÍO]» y «Total S/ [TOTAL]» (CUS-CHK-026); el envío se tacha si hay promoción (CUS-CHK-016). Los montos son los de la cotización.
5. **Términos:** «Al confirmar aceptas los Términos y la Privacidad», con enlaces de 48 dp de alto.
6. **Barra de acción (fija):** «Confirmar pedido» y, a la derecha, «S/ [TOTAL]». Si falta algo, el botón dice qué hacer y lleva al campo, en el orden de CUS-CHK-013. Bajo el botón va siempre el método elegido («Incluye S/ 4.00 de envío · Efectivo al recibir»): nada se envía sin que se lea ahí. Encima, solo mientras falte pedir el permiso y solo a quien la necesita para pagar al recibir (CA-CHK-16), «Comparte tu ubicación para poder pagar al recibir.» (Jesús, 2026-12-26 y 2026-12-27); en duda de si la necesita, en su lugar, «Usamos tu ubicación mientras haces el pedido para saber si puedes pagar al recibir. Si no la compartes, igual puedes pedir.» (Jesús, 2026-12-28).

## Estados

| Estado | Qué se ve | Requisito |
|---|---|---|
| Cargando la cotización | Esqueletos en resumen y pagos; botón deshabilitado | CUS-CHK-014 |
| Revalidando la bolsa | Botón deshabilitado con «Estamos verificando tu bolsa con el menú actual.» | CUS-CHK-014 |
| Falta un dato | Botón con la acción («Agrega tu dirección», «Verifica tu celular», «¿Con cuánto pagas?») | CUS-CHK-013 |
| GPS dudoso con historial y pago al recibir | Hoja de bloqueo: «Reintentar» o «Pagar por adelantado». En Android no ocurre: al cliente de confianza no se le pide ni se le lee la ubicación (Jesús, 2026-12-27) | CUS-CHK-009, CA-CHK-19 |
| Permiso de ubicación negado o sin GPS | El pedido sigue; el cliente pasa a prepago o a llamada según el servidor | CUS-CHK-009 |
| Negocio cerrado o pausado | Aviso y botón deshabilitado | CUS-CAT-012 y CUS-CAT-014 (catálogo, aún sin migrar) |
| Caso de pago sin resolver | El servidor responde con un código de error al crear el pedido; la app lo muestra y lleva al caso, sin decidir nada | CUS-CHK-019 |
| Cuenta bloqueada | Vista de bloqueo con soporte por WhatsApp. Android dice «Tu cuenta está en pausa por ahora.» | CUS-CHK-012 |
| Error del servidor | Mensaje comprensible según el `code`, nunca el texto crudo | CUS-CHK-020 |
| El total cambió (Android y web) | No se envía. Ya con los montos nuevos: «El total cambió a S/ [TOTAL]. Revísalo y vuelve a confirmar.» En Android, también si cambia justo al crear el pedido y lo rechaza el servidor: no se creó nada, se cotiza otra vez y nunca se reenvía solo. Si ese cambio obliga a pagar por adelantado o deja corto el billete, el aviso es el de ese caso, con el total nuevo a la vista. Si un envío anterior quedó sin respuesta y sí creó el pedido, el toque abre ese pedido; si todavía no se sabe, con el total nuevo ya a la vista se lee «Tu pedido anterior todavía se está procesando. Espera unos segundos y vuelve a tocar.» | CUS-CHK-007, CUS-CHK-030, CA-CHK-18, CA-CHK-20 |
| El pedido nació con otro total (Android) | Solo con un servidor que todavía no rechaza el total cambiado: se abre el pedido ya creado, con el aviso de `seguimiento/seguimiento` | CUS-CHK-030 |
| Las opciones cambiaron | La app lo dice y pide revisar antes de volver a confirmar. En Android, también apenas se cambia de dirección, de modalidad o de bolsa: si el método que estaba puesto deja de valer y queda otro, sale el mismo aviso; nunca se cambia en silencio. Si la bolsa cambia mientras carga o al confirmar, los platos, los datos del negocio, la cotización y el envío son siempre de la bolsa de ahora: lo que no se llegó a ver no se envía. El nombre y la dirección elegidos se conservan, y si un pedido anterior quedó sin respuesta se sigue avisando de ese | CUS-CHK-007, CUS-CHK-029 |
| Enviando | Botón con progreso; no se puede tocar dos veces; misma `Idempotency-Key` si hay que reintentar | CUS-CHK-010 |
| Ya hay un pedido activo en ese restaurante (web) | «Ya tienes un pedido activo en este restaurante. Espera a que termine antes de hacer uno nuevo.» y, en lugar del botón de confirmar, «Ver mis pedidos»; la bolsa se queda | CUS-CAT-018, CA-CHK-18 |
| No sabemos si el pedido llegó | Android: aviso para revisar «Mis pedidos» antes de repetir, también si el envío sin respuesta creó un pedido que sigue en curso y la bolsa de ahora es otra: no se vacía, y como consta que llegó dice «Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?», con los mismos botones «Ver mis pedidos» y «Ya revisé, hacer este pedido», este activo desde el principio (si no se sabe, solo después de abrir «Mis pedidos»). Si aquel pedido ya se entregó o se canceló, no hay aviso y se crea el nuevo. Web: «No sabemos si el pedido entró. Vuelve a tocar el botón: si ya entró, no se duplica.», con el mismo botón, también después de recargar; si consta que llegó y no se sabe cuál es, «Tu pedido sí se envió.» y «Ver mis pedidos»; si además no consta que sea lo de la bolsa, «Tu pedido anterior sí llegó al restaurante. ¿Quieres hacer otro?», con «Ver mis pedidos» y «Ya revisé, hacer este pedido»; si entró otra cuenta, «No sabemos si tu pedido anterior llegó» y «Cambiar de cuenta» | CUS-CHK-010, CA-CHK-15, CA-CHK-18 |

## Movimiento

Botón: escala 0,97 al tocar. Opciones en gris: si se tocan, la línea del motivo vibra 150 ms. Al confirmar: check animado y paso al seguimiento. Respeta «reducir movimiento». En Android la opción elegida ya no se expande en 200 ms (rediseño delegado del 2026-12-29, pendiente del visto bueno de Jesús).

## Diferencias por plataforma

- La web del cliente se apaga: no recibe el rediseño. Sí recibe los arreglos que Jesús aprueba uno por uno (el total que cambió, 2026-12-26).
- En Android el recojo hoy conserva la pregunta «¿Vas al local ahora?», y la app aún no lee el GPS (se implementará: CUS-CHK-009 y CUS-CHK-027 siguen vigentes); ambas cosas están en los defectos de la capacidad.
