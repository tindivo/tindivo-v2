# Antifraude: a quién se le fía la comida

> Verificado: 2026-10-10 · entorno: `tindivo-prod` (solo lectura: `app_settings`, funciones de riesgo, conteos) +
> `develop@7d00aa4` · enmienda 2026-11-17: «En el mostrador no se fía», contra `0283` y `payment-rules.ts` · Fuente de las reglas: `DECISIONS.md §8` · Pedidos: `Docs/negocio/servicios/pedidos-restaurante.md` ·
> Enmienda 2026-11-21 (Jesús): reglas 4 y 6 (sin GPS; sin compra previa, solo prepago) ·
> Enmienda 2026-12-27 (Jesús): regla 4 (la app Android no pide la ubicación al cliente de confianza)

## Qué se protege

La comida que se cocina **antes de cobrar**. En contraentrega el negocio cocina y el motorizado cobra en la puerta: si
el cliente no aparece o no existe, el negocio pierde el plato. Todo el antifraude está pensado para ese caso; un
prepago ya pagó y no se valida por llamada.

El antifraude es **humano**: ante la duda, la cajera llama antes de cocinar. **Por qué:** en un pueblo, una llamada
distingue al vecino del pedido falso mejor que cualquier regla, y no deja a nadie sin pedir.

## Cómo se decide si un pedido de la app puede pagar al recibir

**Confirmado por Jesús el 2026-10-10**, en su resumen: «para todos, prepago; contraentrega para quien está en San
Jacinto con la ubicación o tiene su número en el directorio, o ya hizo al menos un pedido», más el tope de S/ 80 y los
strikes. En este orden; el riesgo manda sobre cualquier historial:

1. **Cliente bloqueado** (`customer_is_blocked`): no puede pedir.
2. **Con strikes** (`customer_requires_prepayment`; strikes anclados al teléfono **y** a la dirección, de modo que
   cambiar uno no limpia el otro): con **2**, solo prepago; con **3**, bloqueo de **30 días**, tampoco prepago.
3. **Monto grande**: por encima de **S/ 80** (`prepay_threshold`), prepago aunque sea conocido.
4. **Compra previa** (`customer_contraentrega_decision`, en su versión de la `0286`), resuelta por el teléfono
   verificado por SMS: basta una entrega de esta cuenta, una entrega a este teléfono (también las manuales de la cajera)
   o una fila de este teléfono en el directorio de direcciones usada dentro de la ventana de
   `app_settings.data_retention.addressDirectoryMonths` (24 meses; cuenta lo más reciente entre `last_used_at`,
   `updated_at` y `created_at`). Si el número tiene otro dueño, o lo tuvo con una asignación terminada dentro de la
   ventana de `phoneAssignmentsMonths` (24 meses), solo vale una entrega de esta cuenta a ese número hecha durante su
   asignación actual (`0277`). Con eso, contraentrega **sin llamada**. La tercera vía se puede conseguir
   llamando al restaurante y cancelando: se acepta a propósito, porque los strikes se evalúan antes. **Sin GPS** (permiso
   negado o sin señal), la compra previa sigue pudiendo pagar al recibir: negarlo nunca impide pedir. El GPS no condiciona la
   **elegibilidad** por compra previa, pero si se envía, una distancia de más de 400 m al punto de entrega pasa el pedido a la
   llamada (`validando`, `gps_warning_zone`). Sin GPS (`failed`) ese disparador no se evalúa; siguen el bloqueo, los
   strikes, el tope de S/ 80, la zona de entrega y las reglas generales de validación (`app_settings.validation`).
   Consecuencia aceptada (Jesús, 2026-11-21): a quien tiene compra previa, negar el GPS le evita esa llamada por distancia
   y las hojas «lejos» y «señal mala» de la app.
   **Android ya no la pide ni la lee en el checkout a quien el servidor marca `trusted`** (Jesús, 2026-12-27): sus pedidos
   llegan siempre con `failed`, así que la llamada por estar a más de 400 m no salta para ellos. Se acepta a propósito, por
   rapidez. A los demás se les sigue pidiendo, y en duda también (CA-CHK-18). El servidor no cambia.
5. **Sin historial pero con GPS en vivo dentro de San Jacinto**: puede pagar al recibir, **con llamada** (`validando`).
   **Por qué no sin llamada:** el GPS del navegador se falsifica fácil; tratarlo como compra previa regalaría
   contraentrega libre a un primer pedido falso.
6. **Cliente nuevo sin nada de lo anterior**: solo prepago (el servidor ya lo hace así; decisión de Jesús, 2026-11-21).

Los pedidos manuales de la cajera no pasan por estas reglas: ella tiene al cliente al teléfono.

## La llamada (`validando`)

La hace la **cajera**; Jesús escala. **En la práctica la cajera rara vez llama o escribe** (Jesús, 2026-10-10): resuelve
la validación desde el tablero. Se acepta por ahora, sabiendo que el GPS se puede falsificar; mostrarle qué filtro
pasó cada cliente nuevo está en el backlog (punto 8). Tiene **8 minutos** (`timers.validationMinutes`, 8 desde el 2026-12-05 por decisión de Jesús; migración `0305`) o el pedido se cancela
(`validation_timeout`).

**El panel le dice qué hacer** (Jesús, 2026-12-26): en el detalle de un pedido por validar, encima de «Rechazar» y
«Aceptar pedido», sale «Llama al cliente y confirma el pedido antes de aceptar.» con el botón «Llamar al cliente», que
marca su celular. Avisa y facilita, no bloquea: puede aceptar sin haber llamado. No sale en los demás pedidos ni cuando
lo que se revisa es la captura de un prepago; si el pedido no trae celular, queda la frase sin el botón.

Los umbrales de cuándo pedir llamada viven en `app_settings.validation` (monto, mismo
teléfono repetido, picos de pedidos; la regla de direcciones cercanas está apagada desde la `0149` porque «tres pedidos
en media cuadra en una hora es una noche buena, no fraude»).

## En el mostrador no se fía

Pedidos que el cliente hace desde la app:

| | Entrega | Recojo «ahora» | Recojo «más tarde» |
|---|---|---|---|
| Efectivo en caja | ✅ | ⛔ prepago | ⛔ prepago |
| Yape al recibir | ✅ | no existe | no existe |
| Prepago con captura | ✅ | ✅ | ✅ |

**Todo recojo pedido desde la app va prepagado** y llega a cocina pagado (decisión de Jesús del 2026-10-29, ratificada
el 2026-11-17; `DECISIONS.md`, «Decisiones de producto de la app cliente»). **Por qué:** en un recojo no hay motorizado
que cobre al final, y el cliente puede no venir. Hasta la `0283`, el recojo «ahora» admitía pagar en caja; desde ella,
`create_customer_order` rechaza todo recojo que no sea prepago (`pickup_requires_prepaid`). La regla vive en
`customerPaymentIntents` (`packages/contracts/src/payment-rules.ts`) y en esa función; el CHECK
`orders_pickup_payment_chk` (`0223`) queda de suelo y sigue admitiendo las filas históricas de recojo «ahora» en caja.

**Solo aplica al canal de la app.** Los pedidos que la cajera teclea desde el panel del negocio
(`create_business_manual_order`) no cambian: el cliente está en el mostrador o al teléfono y el negocio decide.

## Strikes: de dónde salen

- **No-show en la puerta:** el motorizado espera **5 minutos** desde que marcó que llegó (`noShowWaitMinutes`) y lo
  reporta: strike, reporte para Jesús y aviso al cliente. **Si el pago ya estaba confirmado** (prepago verificado o
  pago único que el negocio confirmó), **no hay strike** (`0306`; Jesús, 2026-12-20): la misma regla que el recojo.
- **No-show en el mostrador** (`pickup_no_show`, `0220`): mismo plazo desde que el pedido quedó listo. Se ancla solo al
  teléfono (en un recojo no hay dirección). **Si el pedido ya estaba pagado, no hay strike** (`0224`): el negocio no
  perdió nada.

## Efectivo en la puerta

En los pedidos de la app, el billete máximo que acepta el motorizado es **S/ 100** (`max_cash_bill`) y el vuelto máximo,
**S/ 50** (`max_change`), salvo que la cajera declare otro vuelto para la noche (`0185`). La vía manual no valida el
vuelto: la cajera ya sabe con cuánto cuenta.

## Lo que pasa de verdad (al 2026-10-10)

- **Nunca se ha registrado un no-show, un strike ni un bloqueo**: ni un pedido cancelado por `no_show` o
  `pickup_no_show`, `customer_strikes` vacía y ningún perfil con `blocked_until` o contraentrega bloqueada, en unos
  1,000 pedidos entregados desde el 2026-08-08.
- En 30 días, **12 pedidos** pasaron por la llamada (4 por zona GPS dudosa, 4 por cliente nuevo con GPS local, 4 por la
  regla general) y **1** se canceló porque nadie validó a tiempo.

**En la práctica** (Jesús, 2026-10-10): el no-show no se ha usado. Si el cliente no sale, el motorizado sigue con
sus otros pedidos. Falta la prueba: una foto de que el cliente no sale, que debería pedirse al cumplirse los 5 minutos
de espera. Está en el backlog (`Docs/trabajo/backlog.md`).

## Pendientes

Ninguna.
