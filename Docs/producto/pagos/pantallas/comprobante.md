---
canvas: [Comprobante-vacio, Comprobante]
requisitos: [CUS-PAY-001, CUS-PAY-002, CUS-PAY-003, CUS-PAY-004, CUS-PAY-005, CUS-PAY-006, CUS-PAY-007, CUS-PAY-008, CUS-PAY-009, CUS-PAY-011, CUS-PAY-013, CUS-PAY-015, CUS-PAY-016, CUS-PAY-017]
operaciones: [getPrepayInfo, createPrepayProofUploadUrl, confirmPrepayProof, getCustomerOrder]
textos: []
tokens: []
codigo:
  web: [apps/customer/components/prepay-proof-section.tsx, apps/customer/components/proof-hold.tsx, apps/customer/lib/proof-note.ts, apps/customer/lib/proof-send.ts]
  android: [apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/PrepaySection.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/PrepayPayeeCard.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/PrepayViewModel.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/ProofImageEncoder.kt, apps/android/customer/src/main/kotlin/com/tindivo/customer/feature/orders/ProofSender.kt]
  ios: []
---

# Pagar y subir comprobante

> Maquetas: `Comprobante-vacio` (sin captura) y `Comprobante` (captura lista). La maqueta `Comprobante-plin`, con la cuenta secundaria, queda fuera hasta que Jesús decida la cuenta secundaria (decisión G de `Docs/trabajo/app-cliente/decisiones-abiertas.md`).

| | |
|---|---|
| **Tarea de la persona** | Pagar exacto al negocio dentro del plazo y enviar la captura como comprobante. |
| **Se llega desde** | La tarjeta de pago del seguimiento (`pagos/tarjeta-de-pago`), cuando el pedido pasa a esperar el pago porque el negocio aceptó: «Restaurante confirmó. Paga ahora». También desde la notificación «Ya puedes pagar». |
| **Se sale hacia** | «Enviar comprobante»: vuelve al seguimiento en «Verificando tu comprobante de pago». Plazo vencido: el seguimiento cancelado («Se acabó el tiempo para pagar»). Dos rechazos: el caso de pago (CUS-PAY-008, CUS-PAY-009). |

Es la pantalla de la **captura obligatoria**: la del cliente no confiable, o la del confiable que decide subirla. La captura la revisa el restaurante, que es el único que confirma el pago (CUS-PAY-015). Es un solo pago: cualquier incidencia va a «Ayuda con este pedido» (CUS-PAY-016).

## Contenido, de arriba abajo

1. **Barra superior:** volver, «Pagar y subir comprobante» y el reloj «Quedan [PLAZO]», que pasa a rojo con menos de 2 min.
2. **Monto:** «Paga exacto a [NEGOCIO]» y «S/ [TOTAL]» grande. El total es el del pedido, el que fijó el servidor.
3. **Tarjeta de cuenta:** rótulo «Con Yape o Plin» (con logos), el número del negocio, «Titular: [nombre]», «Copiar» (cambia a «Copiado» con check) y «Ver QR» (hoja con el QR grande).
4. **Captura:** sin captura, «Subir captura» (el selector del sistema: cámara o galería). Con captura: miniatura, «Captura lista» y «Cambiar».
5. **Aviso antes de enviar:** «El restaurante y el motorizado asignado podrán ver esta captura. Muestra solo esta operación y oculta información ajena al pago.» (CUS-PAY-015).
6. **Barra de acción (fija):** «Enviar comprobante». Sin captura queda deshabilitado y dice «Adjunta la captura para enviar»; con captura, se habilita.

## Estados

| Estado | Qué se ve | Requisito |
|---|---|---|
| Cargando datos de pago | Esqueletos de monto y cuenta; botón deshabilitado | CUS-PAY-002 |
| Error al cargar | «No pudimos cargar los datos para pagar.» y «Reintentar» | CUS-PAY-002 |
| Sin captura | «Subir captura»; botón gris con «Adjunta la captura para enviar» | CUS-PAY-003 |
| Captura lista | Miniatura, «Captura lista», «Cambiar»; botón habilitado | CUS-PAY-003 |
| Quedan menos de 2 min | Reloj rojo | CUS-PAY-001 |
| Enviando | Botón con progreso («Subiendo…») y luego check | CUS-PAY-004 |
| Enviado | «Recibimos tu comprobante. El negocio lo está revisando.» | CUS-PAY-004 |
| Comprobante inválido, primer intento | «Tu comprobante no fue válido. Revisa e intenta de nuevo. Te queda 1 intento.» | CUS-PAY-005 |
| Comprobante inválido, segundo intento | Pedido cancelado por comprobante rechazado en firme: «No pudimos validar tu pago» y la vía de «Ayuda con este pedido» | CUS-PAY-005, CUS-PAY-009 |
| Plazo vencido | «Se acabó el tiempo para pagar», «Estamos revisando en qué quedó tu pedido.» y el enlace de ayuda «Si ya pagaste, escríbenos», que sigue en el pedido ya cancelado por no pagar a tiempo (Jesús, 2026-12-22) | CUS-PAY-001 |
| Sin conexión al enviar | «No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.» | CUS-PAY-004 |
| No se sabe si llegó la captura (Android) | «No sabemos si llegó tu captura», «No transfieras de nuevo…», volver a enviarla y «Escríbenos por WhatsApp». Sin número, QR ni monto. La duda queda guardada en el celular, sigue al cerrar y reabrir, y solo la levanta el servidor: captura en revisión, pago confirmado, rechazo (un intento más) o pedido que ya no espera el pago. Que todavía no se vea la captura no la levanta, ni un dato atrasado que habla de una captura anterior, ni que el servidor diga que no a otra captura (C1D-003) | CUS-PAY-004 |
| El celular no pudo guardar el envío (Android) | No se confirma nada: «No pudimos enviarla: tu celular no guardó el envío. Libera espacio e inténtalo de nuevo.», con «Reintentar», que no sube la foto otra vez, y la pantalla de la fila siguiente, sin «Todavía no pagué»: acaba de querer mandar una captura. Sigue así al girar, al salir y volver a entrar y si Android cierra la app; se guarda en cuanto el celular vuelve a escribir. Si la persona cierra la app desde recientes antes de eso, se olvida; en ese caso la captura nunca se confirmó al servidor. «Todavía no pagué» reaparece al salir y volver a entrar al pedido (C1D-003; texto aprobado por Jesús, 2026-12-25) | CUS-PAY-004 |
| No se sabe si ya se envió una captura (Android) | El registro del celular se perdió, o no se puede leer o escribir: «Espera antes de pagar», «Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.», «¿Ya pagaste? Sube tu captura», «Todavía no pagué», que muestra cómo pagar, y «Escríbenos por WhatsApp». Si el celular no puede guardar esa respuesta, no muestra cómo pagar, porque después no podría mandar la captura: «Tu celular no pudo guardar tu respuesta. Libera espacio e inténtalo de nuevo.» Un tropiezo pasajero se vuelve a intentar solo. Si el registro se perdió, vale para cada pedido que la app no haya visto antes de que el negocio lo aceptara, hasta que el servidor lo aclare o la persona conteste. Con dos pantallas del mismo pedido abiertas, una puede volver a mostrar «no se sabe» después de aclararlo en la otra (C1D-005; textos aprobados por Jesús, 2026-12-25) | CUS-PAY-002, CUS-PAY-004 |
| Se tocó enviar y no consta qué pasó (web) | Desde antes de la primera petición, sin número, QR, monto ni «Paga ahora», ni aquí ni en la portada: «No sabemos si llegó tu captura», «Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.», la captura con «Volver a enviar la captura» (o «Subir captura» si se recargó), «Escríbenos» y «Todavía no pagué», que vuelve a mostrar cómo pagar y se ofrece mientras el servidor espere el pago, diga lo que diga la hora del celular. Mientras una pestaña la envía, las demás dicen «Enviando…». Si lo que falló fue la subida, el título es «No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.» Cada envío queda anotado en una cookie por cuenta y pedido: sigue al recargar, al cerrar la pestaña y en las demás pestañas del navegador. Deja de valer cuando el negocio rechaza la última captura enviada desde este navegador o cuando el pedido ya no espera el pago; el rechazo de una anterior, o de la que envió otro aparato, no la levanta. Reenviar la misma captura no gasta otro intento | CUS-PAY-002, CUS-PAY-004 |
| Imagen ilegible o muy pesada | «No pudimos leer esa imagen. Elige otra captura.» o «La imagen es demasiado pesada. Elige otra captura.» y «Elegir otra captura» | CUS-PAY-003 |
| Android 8 con una foto HEIC | «No pudimos leer esa foto. Haz una captura de pantalla del pago y súbela de nuevo.» | CUS-PAY-003 |
| Corte de red durante la subida (Android) | La app reintenta una vez sola; si vuelve a fallar: «No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.» | CUS-PAY-003, CUS-PAY-004 |
| El pedido ya no espera pago | Se retira la pantalla y se refresca el seguimiento: «Tu pedido ya no está esperando el pago. Estamos actualizando su estado.» | CUS-PAY-001 |
| Sin cuenta publicada | «Todavía no vemos a qué número pagar. Vuelve a abrir tu pedido en un momento.» | CUS-PAY-002 |

## Movimiento

Al abrir, la tarjeta de cuenta entra con subida de 8 px y fundido en 200 ms. «Copiar» cambia a «Copiado» con check (escala 0,97 al tocar). «Ver QR» abre una hoja inferior. Al elegir la captura, la miniatura entra con escala de 0,9 a 1 y el botón pasa de gris a naranja. Al enviar, el botón muestra progreso circular y luego check. Con «reducir movimiento»: sin animaciones.

## Diferencias por plataforma

- La captura sale siempre en JPEG, sin ubicación, en Android e iOS (CUS-PAY-003). iOS elige con PHPicker y recodifica a JPEG.
- Hoy Android no tiene pantalla propia: la sección vive dentro del detalle del pedido y solo para el pedido que espera el pago. «Guardar» el QR necesita permiso o la API de medios: sin definir.
