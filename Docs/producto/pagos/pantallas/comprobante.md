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

1. **Barra superior:** volver, «Pagar y subir comprobante» y el reloj «Quedan [PLAZO]», que pasa a rojo en el último tercio del plazo, con tope de 3 minutos (CUS-TRK-005).
2. **Monto:** «Paga exacto a [NEGOCIO]» y «S/ [TOTAL]» grande. El total es el del pedido, el que fijó el servidor.
3. **Tarjeta de cuenta:** rótulo «Con Yape o Plin» (con logos), el número del negocio, «Titular: [nombre]», «Copiar» (cambia a «Copiado» con check) y «Ver QR» (hoja con el QR grande).
4. **Captura:** sin captura, «Subir captura» (el selector del sistema: cámara o galería). Con captura: miniatura, «Captura lista» y «Cambiar».
5. **Aviso antes de enviar:** «El restaurante y el motorizado asignado podrán ver esta captura. Muestra solo esta operación y oculta información ajena al pago.» (CUS-PAY-015).
6. **Barra de acción (fija):** «Enviar comprobante». Sin captura queda deshabilitado y dice «Adjunta la captura para enviar»; con captura, se habilita.

## Estados

| Estado | Qué se ve | Requisito |
|---|---|---|
| Cargando datos de pago | Esqueletos de monto y cuenta; botón deshabilitado | CUS-PAY-002 |
| Error al cargar | «No pudimos cargar los datos para pagar.» y «Reintentar». En la web, además, se vuelve a leer sola cada 8 segundos y al volver a la pestaña; hasta tener la cuenta no se dice «Paga ahora» ni corre el reloj, y quien ya pagó puede subir su captura | CUS-PAY-002 |
| Sin captura | «Subir captura»; botón gris con «Adjunta la captura para enviar» | CUS-PAY-003 |
| Captura lista | Miniatura, «Captura lista», «Cambiar»; botón habilitado | CUS-PAY-003 |
| Último tercio del plazo, con tope de 3 minutos | Reloj rojo | CUS-PAY-001, CUS-TRK-005 |
| Enviando | Botón con progreso («Subiendo…») y luego check. En Android, solo «Subiendo…» con su indicador, «No salgas todavía.» (salir corta el envío; texto aprobado por Jesús, 2026-12-26) y la foto: ni número, QR y monto, ni avisos de no pagar, porque va todo bien | CUS-PAY-004 |
| Enviado | «Recibimos tu comprobante. El negocio lo está revisando.» | CUS-PAY-004 |
| Comprobante inválido, primer intento | «Tu comprobante no fue válido. Revisa e intenta de nuevo. Te queda 1 intento.» | CUS-PAY-005 |
| Comprobante inválido, segundo intento | Pedido cancelado por comprobante rechazado en firme: «No pudimos validar tu pago» y la vía de «Ayuda con este pedido» | CUS-PAY-005, CUS-PAY-009 |
| Plazo vencido | «Se acabó el tiempo para pagar», «Estamos revisando en qué quedó tu pedido.» y el enlace de ayuda «Si ya pagaste, escríbenos», que sigue en el pedido ya cancelado por no pagar a tiempo (Jesús, 2026-12-22). Es el minuto, más o menos, que tarda el servidor en cancelar: aparece solo al llegar a cero, sin número, QR, monto a transferir ni «Ahora te toca pagar». En la web (Jesús, 2026-12-27), quien ya tocó enviar conserva su pantalla (fila «Se tocó enviar y no consta qué pasó»), y quien ya había elegido la captura todavía la puede enviar; si el servidor da más tiempo o cambia el estado, la pantalla lo sigue. El plazo es el del servidor (`currentWait` de `getCustomerOrder`), contado con un reloj que no depende de la hora del celular y leído otra vez cada 8 segundos y al volver a la pestaña. Una vez vencido, una respuesta sin plazo no lo deshace: lo levantan un plazo nuevo u otro intento, como en Android. Si al abrir la hora del celular ya pasó del plazo, hasta 3 segundos se espera la primera respuesta sin mostrar a quién pagar ni la subida, y sin decir que venció. Si nunca constó que venció, la web no esconde cómo pagar: la cuenta regresiva sale de la hora del celular y, vencida, dice «Procesando…», con el enlace «Si ya pagaste, escríbenos» | CUS-PAY-001 |
| Sin conexión al enviar | «No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.» En Android, además, la fila siguiente | CUS-PAY-004 |
| Se quiso enviar una captura y no llegó, o el servidor dijo que no (Android) | Quien toca «Enviar comprobante» quizá ya transfirió: queda guardado en el celular antes de la primera petición, y desde ahí no se enseña número, QR ni monto, tampoco al cerrar y reabrir ni si la oferta de pagar se va y vuelve. Se ve «Tu captura no se envió» (texto aprobado por Jesús, 2026-12-26), «Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.», la captura en pequeño con el motivo del fallo y «Cambiar» al lado, y un solo botón principal, a la vista sin bajar en un teléfono de 360 × 800: «Reintentar», o «Elegir otra captura» si esa foto no sirve. El aviso de quién verá la captura ya se leyó antes de enviarla: aquí va debajo del botón. Como salida secundaria, «Todavía no pagué», ahí mismo y con la protección de la fila «No se sabe si ya se envió»: vuelve a mostrar cómo pagar, sin la foto de antes. No dice «No sabemos si llegó tu captura»: se sabe que no. Lo cierran otra captura de este celular que sí llegue, el pago confirmado, el pedido terminado o «Todavía no pagué». Que el negocio rechace una captura no lo cierra: esta no llegó, así que la rechazada es otra, quizá de otro aparato; solo se quita la foto elegida, para no reenviar sin querer la rechazada. Mientras el negocio revisa la de otro aparato se ve «Captura enviada». En el pago opcional, si además se deja de ofrecer el pago, la tarjeta no desaparece: «Tu captura no se envió», «No transfieras de nuevo. Escríbenos para revisarlo.» y «Escríbenos por WhatsApp», sin nada con qué pagar. Una captura que no llega no gasta intento. Con dos pantallas del mismo pedido abiertas, la otra se entera en el acto y, si una lo aclara, la otra pregunta al servidor antes de ofrecer el pago (C1D-003) | CUS-PAY-002, CUS-PAY-004 |
| No se sabe si llegó la captura (Android) | «No sabemos si llegó tu captura», «No transfieras de nuevo…», volver a enviarla y «Escríbenos por WhatsApp». Sin número, QR ni monto. La duda queda guardada en el celular, sigue al cerrar y reabrir, y solo la levanta el servidor: pago confirmado, pedido terminado, o que nombre esa misma captura, en revisión o rechazada (el celular guarda una huella de su ruta, no la ruta ni la foto). Si ese intento lo gastó otra captura, de otro aparato, esta ya no puede llegar: pasa a la fila anterior, sin volver a enseñar a quién pagar. Que se deje de ofrecer el pago no la levanta: el aviso sigue y, si la oferta vuelve, no enseña a quién pagar. Que todavía no se vea la captura no la levanta, ni un dato atrasado que habla de una captura anterior, ni que el servidor diga que no a otra captura (C1D-003) | CUS-PAY-004 |
| El celular no pudo guardar el envío (Android) | No se manda nada: «No pudimos enviarla: tu celular no guardó el envío. Libera espacio e inténtalo de nuevo.», con «Reintentar», y la pantalla de la fila siguiente, también con «Todavía no pagué». Sigue así al girar, al salir y volver a entrar y si Android cierra la app; se guarda en cuanto el celular vuelve a escribir. Si la persona cierra la app desde recientes antes de eso, se olvida; en ese caso la captura nunca se confirmó al servidor (C1D-003; texto aprobado por Jesús, 2026-12-25) | CUS-PAY-004 |
| No se sabe si ya se envió una captura (Android) | El registro del celular se perdió, o no se puede leer o escribir: «Espera antes de pagar», «Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.», «¿Ya pagaste? Sube tu captura», «Todavía no pagué», que muestra cómo pagar, y «Escríbenos por WhatsApp». Si el celular no puede guardar esa respuesta, no muestra cómo pagar, porque después no podría mandar la captura: «Tu celular no pudo guardar tu respuesta. Libera espacio e inténtalo de nuevo.» Un tropiezo pasajero se vuelve a intentar solo. Si el registro se perdió, vale para cada pedido que la app no haya visto antes de que el negocio lo aceptara, hasta que el servidor lo aclare o la persona conteste. Con dos pantallas del mismo pedido abiertas, una puede volver a mostrar «no se sabe» después de aclararlo en la otra (C1D-005; textos aprobados por Jesús, 2026-12-25) | CUS-PAY-002, CUS-PAY-004 |
| Se tocó enviar y no consta qué pasó (web) | Desde antes de la primera petición, sin número, QR, monto ni «Paga ahora», ni aquí ni en la portada: «No sabemos si llegó tu captura», «Si ya transferiste, no lo hagas de nuevo: sube tu captura o escríbenos.», la captura con «Volver a enviar la captura» (o «Subir captura» si se recargó), «Escríbenos» y «Todavía no pagué», que vuelve a mostrar cómo pagar (o, si para el servidor ya venció, que se acabó el tiempo) y se ofrece mientras el servidor espere el pago, diga lo que diga la hora del celular. Mientras una pestaña la envía, las demás dicen «Enviando…». Si lo que falló fue la subida, el título es «No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.» Cada envío queda anotado en una cookie por cuenta y pedido: sigue al recargar, al cerrar la pestaña y en las demás pestañas del navegador. Deja de valer cuando el negocio rechaza la última captura enviada desde este navegador o cuando el pedido ya no espera el pago; el rechazo de una anterior, o de la que envió otro aparato, no la levanta. Reenviar la misma captura no gasta otro intento | CUS-PAY-002, CUS-PAY-004 |
| Imagen ilegible o muy pesada | «No pudimos leer esa imagen. Elige otra captura.» o «La imagen es demasiado pesada. Elige otra captura.» y «Elegir otra captura» | CUS-PAY-003 |
| Android 8 con una foto HEIC | «No pudimos leer esa foto. Haz una captura de pantalla del pago y súbela de nuevo.» | CUS-PAY-003 |
| Corte de red durante la subida (Android) | La app reintenta una vez sola; si vuelve a fallar: «No pudimos enviarlo: revisa tu conexión. Tu captura sigue aquí.» | CUS-PAY-003, CUS-PAY-004 |
| El pedido ya no espera pago | Se retira la pantalla y se refresca el seguimiento: «Tu pedido ya no está esperando el pago. Estamos actualizando su estado.» | CUS-PAY-001, CA-PAY-13 |
| Sin cuenta publicada | En Android, «Todavía no vemos a qué número pagar. Cuando lo sepamos, aquí verás cómo pagar.» (aprobado por Jesús el 2026-12-28), con «Espera antes de pagar» y sin «Paga tu pedido», «Paga ahora» ni monto que transferir; sigue el reloj, «¿Ya pagaste? Sube tu captura» y «Si ya pagaste, escríbenos». Vuelve a consultar sola y, cuando aparece la cuenta, enseña cómo pagar. La web, que está congelada, dice «Todavía no vemos a qué número pagar. Vuelve a abrir tu pedido en un momento.» | CUS-PAY-002 |

## Movimiento

Al abrir, la tarjeta de cuenta entra con subida de 8 px y fundido en 200 ms. «Copiar» cambia a «Copiado» con check (escala 0,97 al tocar). «Ver QR» abre una hoja inferior. Al elegir la captura, la miniatura entra con escala de 0,9 a 1 y el botón pasa de gris a naranja. Al enviar, el botón muestra progreso circular y luego check. Con «reducir movimiento»: sin animaciones.

## Diferencias por plataforma

- La captura sale siempre en JPEG, sin ubicación, en Android e iOS (CUS-PAY-003). iOS elige con PHPicker y recodifica a JPEG.
- Hoy Android no tiene pantalla propia: la sección vive dentro del detalle del pedido y solo para el pedido que espera el pago. «Guardar» el QR necesita permiso o la API de medios: sin definir.
