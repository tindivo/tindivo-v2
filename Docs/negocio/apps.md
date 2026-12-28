# Las apps: qué puede hacer cada uno

> Verificado: 2026-11-18 (Motorizado y Apps nativas) y 2026-10-10 (el resto) · entorno: `develop@7d00aa4` (pantallas de cada app) y `tindivo-prod` (solo lectura) ·
> Cómo están construidas: `Docs/arquitectura/README.md` · Nombres: `Docs/glosario.md`

Cuatro apps web, una por rol, más la API que todas usan. El detalle de cada pantalla está en el código
(`apps/<app>/app/`); aquí, para qué sirve cada una y lo que no se ve en la interfaz.

## Cliente (`tindivo.com`)

Ve el catálogo de los negocios, pide (con entrega o recojo), paga contraentrega o prepago con captura, sigue su pedido
en un seguimiento de cuatro pasos (recibido, preparando, en camino, entregado) y reseña. También pide **Entregas**
(`/entregas`) y mira **Store** (`/store`). Entra con su cuenta y verifica su teléfono por SMS.

- El seguimiento simplifica los estados internos: lo define `STATUS_TO_TRACKING` (`packages/contracts`).
- Los avisos de estado le llegan **solo por la app** (push, la pantalla abierta, la pestaña, el pedido en curso al
  volver); la llamada de la cajera es antifraude, no aviso.

## Negocio, para la cajera

Tablero de pedidos en vivo (aceptar, cocina, listo, entregar en mostrador), **pedidos manuales** (`/nuevo`, solo el
total), carta (`/menu`, con franjas horarias por plato), **deuda** con Tindivo y devoluciones (`/deuda`), rendiciones
de **efectivo** de los motorizados, historial, rendimiento, reseñas y configuración (horario, Yape, vuelto disponible).

- **Si suena, se ve:** la alarma de pedido nuevo y el aviso en pantalla salen de una sola función
  (`apps/negocios/lib/orders/attention.ts`). Separarlas perdió un pedido en producción.
- Iconos: subset cerrado (`apps/negocios/AGENTS.md`).

## Motorizado

Cola de pedidos por tomar, su pedido en curso, **Entregas**, rendición de **efectivo** y de lo cobrado en Entregas
(`/efectivo`, `/deuda`), historial, restaurantes y perfil. Lleva hasta 3 espacios de mochila a la vez
(`MAX_SLOTS` en `apps/motorizados/components/capacity-indicator.tsx`; un pedido puede ocupar hasta 3) y hasta 2 entregas. La base solo hace
cumplir el tope al traspasar un pedido (`assignment_rules.maxOccupancySlotsPerDriver`, migración `0130`); `maxOrdersPerDriver` está
sembrado y ninguna función lo lee.

**Tomar** (2026-12-26): se toma deslizando la tarjeta a la derecha, y cada tarjeta de «En espera» que se puede tomar lo dice al pie:
«Desliza → para tomar». La bloqueada (mochila llena, otro pedido va primero, tope de entregas) no se desliza y dice el motivo.

**El cliente no salió**: se reporta desde la hoja de cobro o desde la ficha («Reportar que no apareció»), y en los dos sitios el primer
toque no envía nada (2026-12-27): dice «Espera 5 minutos y llámalo. Si lo reportas, al cliente le queda una falta.» y se confirma con
«Sí, el cliente no salió», que tarda un instante en activarse para que un doble toque no reporte. Con el pago ya confirmado no habla de
falta, porque el servidor no la pone (`0306`).
Los minutos de ese texto son los que exige el servidor (`timers.noShowWaitMinutes`, contados desde «Llegué a la puerta»); la app los
lee al arrancar y, si no puede, usa 5 hasta que lo consigue.

**Sin señal** (2026-12-25, rama `fix/vf-d-r1-moto`): lo tocado se guarda en el teléfono y sale al volver la conexión, en el orden en que se
tocó. «Tomar» no se guarda. Un «soltar» se retira si después se siguió con el pedido, y caduca a los 10 minutos.
Una entrega o un «no apareció» se guarda siempre antes de enviarse (2026-12-26): si mientras tanto entra otra cuenta o se
cierra la app, sale después a nombre de quien la tocó. Si el teléfono no puede guardarla, sale igual y se avisa. Tampoco depende
de la pantalla que la envió: si el servidor falla (5xx, 401, sin red) queda pendiente con un aviso y sale sola; si la niega, queda
un aviso con el motivo y, si es una entrega que se cobra en la puerta, «Si ya cobraste, no vuelvas a cobrar.» (2026-12-27; no sale en
un pedido ya pagado ni en un «no apareció»). Mientras una viaja o está pendiente, ninguna pantalla ofrece cobrar ni cerrar otra vez. Si se cerró el pedido
sin señal y el inicio no está en el teléfono (la ficha se abrió con una recarga o desde un aviso), la ficha se queda en «Falta
confirmar» con el aviso, y va al inicio cuando vuelve la señal (2026-12-27); si el servidor la niega, se queda en la ficha para
volver a registrar la entrega. Un «soltar»
lleva lo que el motorizado veía al tocarlo, y el servidor lo rechaza si después marcó «Llegué» o si lo soltó y lo volvió a tomar
(`0306`), o si el pedido pasó a otro motorizado y volvió (`0313`). En Entregas los pasos no se guardan para reenviarse: sin señal
se dice y se toca otra vez. Si se entregó, soltó o reportó y la señal se va antes de salir, la ficha muestra cómo quedó y va al
inicio cuando vuelve (2026-12-27). Si un paso que llevaba el cobro no se guarda, porque el servidor lo niega o porque se
cae la señal o el servidor, la hoja, que vuelve a ofrecer «Yape» y «Efectivo», dice el motivo y la misma frase.
Mientras ese paso se envía, la hoja no se puede cerrar (sin respuesta, unos 15 segundos).
Lo que sí se guarda es que se tocó (2026-12-28, `apps/motorizados/lib/courier-attempts.ts`): si el paso falla o no se sabe si quedó y la
pantalla ya no está, lo dice el mismo aviso de la comida, a quien lo tocó, también tras recargar. La app le pregunta al servidor cómo
está la entrega y nunca reenvía el cobro; mientras no lo sepa, ni la ficha ni la tarjeta lo vuelven a ofrecer («Falta confirmar»). Un
cobro registrado se recuerda hasta que una lectura lo devuelve cobrado, aunque falle otro paso. Si se recargó con el envío en curso, un
«no está cobrada» solo vale 45 segundos después de abrir la app. Límites: tras un «no», el envío aún puede entrar; se pregunta 5 minutos
desde el toque (o desde que se abre la app) y después solo se nota si alguna pantalla lee la entrega. Cambiar la hora del teléfono no
acorta esos plazos. Con el almacenamiento lleno o bloqueado, lo tocado se olvida al recargar o cerrar; el aviso lo dice. El método que se pinta es el que dice el servidor;
si se registró y no se pudo releer, «Cobrado · falta confirmar cómo». Cada uno
lleva la aceptación que se veía y el servidor lo rechaza si la entrega se soltó y se volvió a aceptar (`0313`). Lo que el teléfono no puede evitar (`apps/motorizados/lib/direct-actions.ts`):

- Si el reloj del teléfono salta más de 45 segundos, una acción puede no esperar a la anterior.
- Con el almacenamiento lleno, dos pestañas no ven lo que la otra está enviando.

## Admin, para Jesús

Monitoreo y pedidos, negocios y motorizados (alta y configuración), **cobros** a los negocios, efectivo, deuda de
Entregas, apelaciones, casos, incidentes, strikes, reportes, reseñas, métricas, auditoría, zonas y referencias del mapa,
configuración (`app_settings`) y **Store**.

## Reseñas

Reglas en `DECISIONS.md §28`: se capturan desde el día 1 y **nada es público**; el negocio ve la nota y las etiquetas,
nunca el texto; la reseña no toca dinero ni asignación; se pide en el pedido siguiente, dentro de 21 días. En
`tindivo-prod`, al 2026-10-10: **41 reseñas, promedio 4.98**.

## Apps nativas

La migración a Swift + Kotlin está en curso. Android ya tiene proyecto en `apps/android/` (módulos `core` y `customer`);
iOS aún no tiene carpeta (`apps/ios/` está por crear). El plan, en `Docs/planes/movil/`; el análisis y el catálogo de
requisitos por app, en `Docs/trabajo/movil/`.
