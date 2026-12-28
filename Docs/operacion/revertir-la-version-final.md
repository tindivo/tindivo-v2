# Revertir y recuperar el pago único de la versión final (migraciones 0302–0311)

> Verificado: 2026-12-25 · base local (Supabase CLI 2.109.1, `supabase-go`), con `scripts/version-final-recuperacion.mjs ensayar` ·
> **nunca se ha ejecutado contra un remoto**

Para cuando las migraciones `0302`–`0311` ya están en producción y hay que quitarlas, o volver a ponerlas después. Las
reglas del pago viven en `Docs/producto/pagos/capacidad.md`; aquí solo está el cómo.

**No devuelve producción a como estaba.** La versión final son 38 migraciones (`0272`–`0317`,
[`ventana-prod.md`](ventana-prod.md)) y aquí solo se deshacen de la `0302` a la `0310`. Las demás se quedan, y la `0273`–`0278`, la
`0282`–`0287`, la `0291`, la `0293` y la `0301` no tienen archivo para revertirlas: se corrigen con una migración nueva.

**Quién:** cada `supabase db push` a producción lo corre Jesús, o quien Jesús autorice para ese push exacto. Es un
cambio de dinero: pasa antes por Codex (`Docs/operacion/codex-auditor.md`). **Cuándo:** revertir y recuperar, fuera del
horario de pedidos: esperan a lo que esté en curso y mientras tanto los pedidos nuevos hacen cola. **Cuánto:** 30 s como
mucho por archivo, y no es una estimación: cada uno fija `transaction_timeout` en 30 s y `lock_timeout` en 10 s, y si no
le alcanza la base corta la conexión y no queda nada a medias.

## Los cuatro archivos

| Paso | Qué hace | Cuándo |
|---|---|---|
| `apagar` | Le quita a la API el permiso de confirmar pagos únicos. Nada más | Lo primero al revertir |
| `revertir` | Deshace de la `0310` a la `0302` | Sin pagos únicos confirmados vivos |
| `recuperar` | Repone de la `0302` a la `0311` y deja la confirmación **apagada** | Cuando se quiera volver |
| `encender` | Devuelve el permiso de confirmar. Nada más | Lo último, con todos los motorizados en la app nueva. También sin haber revertido, si solo se apagó |

**Por qué un solo archivo para las diez.** La CLI aplica cada archivo de `supabase/migrations/` en su propia transacción
y para en el primero que falla. Sueltas, entre la `0302` y la `0306` el negocio ya podría confirmar un pago único y sus
protecciones todavía no estarían: la entrega lo volvería a cobrar y la cancelación no lo devolvería. Las migraciones ya
aplicadas no se editan ni se borran del historial (no se usa `migration repair`).

**Por qué apagar y encender van aparte.** El motorizado con una app anterior a esta entrega no sabe que el negocio ya
confirmó un pago único y propone cobrarlo por Yape: el cliente pagaría dos veces. Desplegar no cambia la app ni la pestaña
que alguien ya tiene abierta. Con la confirmación apagada en la base, un panel abierto desde antes recibe «Por ahora no se
puede confirmar el pago desde aquí», sea cual sea su versión.

**Un archivo por push.** `supabase db push` aplica **todo** lo pendiente: arma cada archivo cuando toca, no los cuatro a
la vez. `encender` no se puede colar junto a `recuperar`: el script no lo escribe si la reversión sigue sin recuperar, ni sin
`--motorizados-renovados`, ni, si hubo reversión, sin `--recuperada <número>`, con el que quien lo corre dice que ya vio `recuperar` aplicada.

**La `0312` no se revierte.** Ata los avisos de cada navegador y de cada app a su sesión (`session_id` en
`push_subscriptions` y `push_devices`), no toca nada de la `0302` a la `0311` y la API de esta entrega la necesita para
activar los avisos. El script ya la da por revisada, con la huella del archivo: si alguien lo cambia, la vuelve a pedir. Existe
`supabase/rollbacks/0312_a_push_registration_ends_with_its_session.rollback.sql`, pero exige antes una API que no la use, y la de
`main` (`a0ef7091`) no sirve a las webs ni al APK nuevos: un fallo se corrige con una migración nueva.

**Antes del push de la `0312`**, dos comprobaciones; si falla cualquiera, no se aplica: se mira primero.

1. En el panel de Supabase, Authentication → Sessions: la duración máxima («Time-box user sessions») y la inactividad
   («Inactivity timeout») apagadas (en `0`), y «una sola sesión por persona» también. Con cualquiera puesta, el servidor borra
   sesiones por su cuenta y, desde la `0312`, con cada una se van los avisos de ese aparato sin que nadie haya salido.
2. Esta consulta, de solo lectura, tiene que dar `t|t|0|0`: se puede crear la clave foránea, apunta a la
   clave primaria, y ni una restricción ni un trigger de borrado ajenos al repo pueden frenar un cierre de sesión.

```sql
select has_table_privilege('postgres', 'auth.sessions', 'references') as puede_crearla,
       exists (select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
                where c.conrelid = 'auth.sessions'::regclass and c.contype = 'p'
                  and cardinality(c.conkey) = 1 and a.attname = 'id' and a.atttypid = 'uuid'::regtype) as clave_primaria,
       (select count(*) from pg_constraint
         where confrelid = 'auth.sessions'::regclass and connamespace <> 'auth'::regnamespace) as otras_fk,
       (select count(*) from pg_trigger
         where tgrelid in ('public.push_subscriptions'::regclass, 'public.push_devices'::regclass)
           and not tgisinternal and tgtype & 8 = 8) as triggers_de_borrado;
```

**Desde la `0312`, si soporte le cambia la clave a un negocio, se lo avisa en el momento.** Cambiarla cierra sus sesiones y, con
ellas, los avisos: la tablet no suena con los pedidos nuevos hasta que alguien vuelva a entrar. Va en `Docs/operacion/deploy.md` §2.1.

**La `0313` no se revierte.** Hace que un «soltar» que llega tarde no valga en otro viaje (`apply_order_transfer` renueva
`heading_at` y `driver_courier_step` compara `accepted_at`). No toca nada de la `0302` a la `0311`, y la API de esta entrega la
necesita para los pasos de Entregas. El script ya la da por revisada, con la huella del archivo: si alguien lo cambia, la vuelve a
pedir. Existe `supabase/rollbacks/0313_a_stale_release_does_not_fit_another_trip.rollback.sql`, con el mismo límite que el de la
`0312`: un fallo se corrige con una migración nueva. Los números de esta guía son el siguiente al último del repo; si hay más, se corren.

**La `0314` y la `0315` no se revierten.** La `0314` hace que la purga por plazo no borre la evidencia de una devolución que el
negocio todavía debe ([`retencion-de-datos.md`](retencion-de-datos.md)); la `0315`, que cerrar la última sesión de una cuenta quite
también sus registros de avisos anteriores a la `0312`. No tocan nada de la `0302` a la `0311`, la API no las nombra y el script ya
las da por revisadas, con su huella. Tienen archivo en `supabase/rollbacks/`, cada uno con lo que se pierde. Si la purga fallara, no se
revierte la `0314`: se para la purga (`Paused` en Inngest).

**La `0316` no se revierte.** Con ella, un pedido solo nace con el total que el cliente confirmó, si la app lo manda
(`expectedTotal`). Rehace `create_order_idempotently`, que nada de la `0302` a la `0311` define, y deja las tarifas
de envío en céntimos completos, lo que ya se cobraba. El script también la da por revisada. Tiene archivo en
`supabase/rollbacks/`. **Con la API nueva y sin la `0316`, porque falte aplicarla o porque se revierta solo ella, el total no se
comprueba y nadie avisa:** no hay error, ni en la app ni en los registros.

**La `0317` no se revierte.** Hace que el comprobante de una cuenta borrada espere a que se cierre su devolución o su reclamo
([`retencion-de-datos.md`](retencion-de-datos.md)). No toca nada de la `0302` a la `0311` y el script ya la da por revisada. Tiene archivo
en `supabase/rollbacks/`, que va antes que el de la `0314`. Sin ella, la noche siguiente se borran esos comprobantes, sin vuelta: si la
purga fallara, se para (`Paused` en Inngest).

**Si `armar` se niega** por migraciones sin revisar, son las posteriores a la `0311` o las que traen un número anterior que
estaba libre (hay ramas con `0294` y `0296`–`0300`): esas también pueden no estar aplicadas. Las pide todas, también las
que solo cambian un ajuste o un permiso, y dice qué nombra cada una de lo que el archivo repone. Míralas: si no cambian una
función, una restricción, un valor de `app_settings` o el permiso de una tabla que este archivo toque, repite con
`--revisada <número>` por cada una (queda escrito en el archivo). Si lo cambian, decide qué versión debe quedar y escribe esa
migración a mano, y conserva la primera línea que genera el script (`-- Generado por…`): sin ella, `armar encender` no reconoce
que la base ya se recuperó. Ojo con las tablas creadas después: la `0307` les quita otra vez la escritura directa de
`authenticated`.

## Revertir

**La API y motorizados NO se bajan.** La API de `main` (`a0ef7091`) no sirve a las webs nuevas, que llaman a rutas que no tiene,
ni al APK nuevo: ese Android exige en
`prepay-info` `totalText`, `currency`, `proofOptional`, `canUploadProof`, `paymentProofStatus` y `paymentVerifiedAt`, y saca
el plazo del pedido de `currentWait`. No hace falta escribir otra versión: la API de esta entrega sirve contra la base
revertida. Lo prueba `api-contra-base-revertida.integration.test.ts` con la base revertida de verdad: cotizar, crear,
`prepay-info`, subir la captura, cancelar, seguimiento, historial y el pedido manual de la cajera. Lo que la base ya no conoce
(confirmar o rechazar un pago único y subir su captura) responde 409. Con la confirmación apagada o la base revertida,
`prepay-info` de un pago único tampoco da el número, el QR ni la subida: la app deja de invitar a pagar por adelantado y el
pedido se cobra al entregar.

1. **Ensaya** (sección de abajo) y deja lista la primera migración, en una rama nueva, con el número siguiente al último:

   ```bash
   node scripts/version-final-recuperacion.mjs armar apagar 0318
   ```

   Pásala por Codex. **Antes del push, sigue «Quien ya transfirió»**, con sus dos listas: nadie confirma ninguno más y se llama
   por los confirmados y por los que no. Si ya se apagó con el freno de la ventana, no se repite: ve al 2, y los números
   que siguen se corren. Aplícala con `supabase db push`: solo quita un permiso y no frena los pedidos.
   Desde aquí nadie confirma un pago único; los que ya estaban confirmados siguen su camino. **Repite esa sección en el acto.**
2. **Vacía los pagos únicos confirmados** (entrega o cancelación), hasta que la lista «Ya confirmados», de la sección «Quien ya
   transfirió», no devuelva filas.

3. Arma la reversión, pásala por Codex, **repite la consulta** y aplícala con `supabase db push`:

   ```bash
   node scripts/version-final-recuperacion.mjs armar revertir 0319
   ```

   Si quedara algún pago confirmado vivo, se niega y dice cuál.
4. Comprueba, solo lectura: `to_regprocedure('public.confirm_delivery_payment(uuid,uuid)')` da NULL. **La Lista 2 no se deja aquí:** sigue cada
   5 minutos en las horas de reparto, también para los pedidos nuevos, hasta recuperar y volver a encender.
5. Las apps:

   | App | Qué se hace |
   |---|---|
   | API | Se queda en esta versión |
   | Motorizados | Se queda en esta versión |
   | Panel de negocios | **Se queda en esta versión.** El botón de confirmar responde el aviso de arriba. La versión anterior no ve los envíos sin confirmar que guardó esta, y la cajera puede volver a crear esos pedidos. Si aun así hay que bajarlo, primero lo que dice `Docs/operacion/deploy.md` §3.1 |
   | Admin y web del cliente | No se tocan |

**Si falla**, no cambió nada y no queda registrada. Con `lock timeout`, `could not obtain lock` (55P03) o `transaction
timeout`, algo estaba en uso: espera un minuto y repite el mismo push. Con `No se revierte…`, resuelve lo que dice el mensaje.

### Quien ya transfirió

Hay dos grupos, y los dos pueden acabar pagando dos veces. Ninguna pantalla lo evita; lo evita una persona llamando. **Desde que empiezas,
nadie confirma ninguno más:** díselo a los negocios lo primero.

**Lista 1 · Ya confirmados y sin terminar.** `apagar` no los toca. Un motorizado con la app vieja, o con un fallo, puede cobrarlos otra vez.
**Tindivo llama a cada motorizado: «no cobres»**; al entregar registra «Yape» sin enseñar el QR (la base no admite otro método). Si
todavía no hay motorizado, se avisa al negocio y se llama en cuanto lo tome alguien. **Si no contesta, llama al cliente:** «Ya está pagado,
no pagues otra vez». **Si cambió el motorizado, llama también al nuevo.** Las dos reglas valen igual en la lista 2 para quien ya pagó. De
solo lectura:

```sql
select o.short_id, o.status, o.payment_verified_at,
       b.name as negocio, b.phone as tel_negocio, o.customer_name, o.customer_phone,
       coalesce(d.full_name, 'SIN MOTORIZADO TODAVÍA') as motorizado, d.phone as tel_motorizado
  from public.orders o
  join public.businesses b on b.id = o.business_id
  left join public.drivers d on d.id = o.driver_id
 where o.payment_intent = 'pending_yape' and o.payment_verified_at is not null
   and o.status not in ('delivered', 'cancelled')
 order by o.payment_verified_at;
```

**Lista 2 · Sin confirmar.** Con la confirmación apagada, el motorizado sigue viendo «Mientras el restaurante no lo confirme, cobra con el
QR»: a quien ya transfirió le cobraría otra vez. De solo lectura:

```sql
select o.short_id, o.status, o.created_at, coalesce(o.payment_proof_status::text, 'sin captura') as captura,
       b.name as negocio, b.phone as tel_negocio, o.customer_name, o.customer_phone,
       d.full_name as motorizado, d.phone as tel_motorizado
  from public.orders o
  join public.businesses b on b.id = o.business_id
  left join public.drivers d on d.id = o.driver_id
 where o.payment_intent = 'pending_yape' and o.delivery_method = 'delivery' and o.payment_verified_at is null
   and o.status not in ('delivered', 'cancelled')
 order by o.created_at;
```

**Quién:** quien corre el push llama; no espera a que llamen ellos. **Cuándo:** las dos listas, antes de `apagar`, justo después (alguien
pudo confirmar mientras tanto) y cada 5 minutos. **Hasta cuándo:** la Lista 1, hasta que salga vacía. La Lista 2, **hasta que se vuelva a
encender, también para los pedidos creados después de apagar o de revertir**: con la base revertida tampoco se puede confirmar. Un teléfono sin
conexión puede seguir enseñando el número que ya tenía, y alguien pudo guardarlo: se siguen todos, también los que no tienen captura.

Con la lista 2:

1. **Tindivo llama al negocio**, pedido por pedido, con captura o sin ella: ¿entró ese monto en tu Yape o Plin? Una captura no
   basta: cuenta lo que ve el negocio en su cuenta.
2. Según lo que diga:

   | El dinero | Antes de apagar | Con la confirmación apagada |
   |---|---|---|
   | **Llegó** | **No se confirma.** Lo mismo que con la confirmación apagada | **Tindivo llama al motorizado** antes de que llegue donde el cliente: no cobra y, al entregar, registra «Yape» sin enseñar el QR. Si todavía no hay motorizado, se le llama en cuanto lo tome alguien |
   | **No llegó y hay captura** | El negocio la rechaza en su panel | **Tindivo llama al cliente**: el pago no aparece y se cobra al entregar; que no transfiera otra vez. Si insiste en que pagó, el negocio vuelve a mirar antes de que salga el pedido |
   | **No llegó y no hay captura** | Nada | **Tindivo llama al cliente**: que no transfiera, paga al entregar. Si dice que ya pagó, vuelve al paso 1 |
   | **El negocio no contesta** | No se apaga todavía. Si es el freno de [`ventana-prod.md`](ventana-prod.md), sí: no se espera | **Tindivo llama al motorizado**: que pregunte al cliente si ya pagó y, si dice que sí, no cobre hasta que el negocio lo mire |

3. **No se cancela un pedido con el dinero ya en el negocio** sin que Jesús diga cómo se devuelve: sin confirmar, la base no
   crea la devolución. Lo mismo si se llegó a cobrar dos veces. Anota el código del pedido, el monto y las dos operaciones.

### Si solo se apagó: volver a encender

Es la salida del freno del paso 20 de [`ventana-prod.md`](ventana-prod.md). Si además se revirtió, no es esto: sigue «Recuperar».

<!-- salida-del-freno: este bloque está igual en ventana-prod.md y en revertir-la-version-final.md; una prueba lo comprueba -->

**Cómo se vuelve a encender, si solo se apagó** (sin haber revertido nada).

**Quién lo decide:** Jesús, nadie más. **Cuándo:** en cuanto se cumplan estas cuatro cosas. No hay otra prisa: apagado, el pago se cobra
al entregar, como siempre.

- [ ] Se sabe por qué al motorizado le pedía cobrar, y ya no pasa. Si era una app vieja, basta la casilla siguiente. Si le pasaba con la app
  nueva, la versión corregida está publicada y la viste funcionar en un teléfono.
- [ ] **Después** de ese arreglo, cada motorizado en turno cerró la app del todo y la volvió a abrir. Quien entre a turno más tarde, también.
- [ ] La lista de pagos ya confirmados sale vacía.
- [ ] Acabas de correr la lista de pagos sin confirmar (la Lista 2) y ya llamaste por cada pedido.

**Mientras siga apagado, repite la Lista 2 cada 5 minutos en las horas de reparto, también para los pedidos nuevos.** La app ya no enseña
el número para pagar por adelantado, pero quien lo guardó puede transferir igual, y ese pago no se puede confirmar: se cobraría dos veces.
A un pedido nuevo se le hace lo mismo que a los demás. No se deja de repetir hasta ver `true` en la consulta de abajo.
**Revertir no lo arregla:** con la base revertida tampoco se puede confirmar ningún pago. La Lista 2 se sigue repitiendo igual, también para los
pedidos nuevos, hasta recuperar y volver a encender.

**Si a las 17:00 del día siguiente todavía no se puede encender,** Jesús elige una de dos y queda escrita en el registro: otra noche apagado, con
una persona que solo repita la Lista 2 y llame, o revertir ([`revertir-la-version-final.md`](revertir-la-version-final.md)). Apagado o
revertido, y sin nadie que la repita, no se abre la web esa noche.

Se arma ese día, no antes: `supabase db push` aplicaría los dos archivos juntos. Con la `0318` ya aplicada:

```bash
cd "/d/Tinkuy Creativo/Proyectos/Tindivo/Code/tindivo-v2-apagar"
supabase migration list --linked      # la 0318 sale en la columna del remoto
node scripts/version-final-recuperacion.mjs armar encender 0319 --motorizados-renovados
git add supabase/migrations && git commit -m "ventana: encender la confirmacion del pago unico"
```

Codex firma ese commit. Después, Jesús:

```bash
supabase db push --linked --dry-run   # solo el archivo de `encender`
supabase db push --linked
```

**No lleva `--recuperada`:** eso es solo para después de `recuperar`. Si el script lo pide, alguien armó una reversión: para, no es este caso.
Con `--motorizados-renovados` declaras la segunda casilla; ni la base ni el script pueden verla.

**Si el arreglo trae una migración, el `0319` es para ella** y `encender` va después, con el siguiente:

1. La `0318` se une a `main` antes que el arreglo. Si no, su `supabase db push` se niega: la base tiene un número que ese código no conoce.
2. El arreglo se firma y se aplica solo, con el `0319`. Si ya habías armado `encender` con ese número y no lo aplicaste,
   bórralo en un commit (`git rm`). Mientras siga ahí, el script no arma otro.
3. En `tindivo-v2-apagar`, `git fetch origin && git merge origin/main`. Claude mira que el arreglo no cambie quién puede confirmar, y se arma así:
   `node scripts/version-final-recuperacion.mjs armar encender 0320 --motorizados-renovados --revisada 0319`.

Comprueba en el SQL Editor:

```sql
-- ventana:permiso-de-confirmar
select has_function_privilege('service_role', 'public.confirm_delivery_payment(uuid,uuid)', 'execute') as encendida;
```

**Debes ver:** `true`. **Si sale `false`:** sigue apagado; sigue con la Lista 2 y pásale la salida a Claude. Con `true`, corre la Lista 2 una vez más y avisa
a los negocios de que ya pueden confirmar; los pedidos por los que ya llamaste siguen como quedaron: el motorizado no cobra.

<!-- fin: salida-del-freno -->

### Qué se queda aunque se revierta todo

| Se queda | Por qué |
|---|---|
| `handle_prepaid_refund_on_cancel` (`0306`), `resolve_fraud_claim`, `resolve_appeal` y `register_appeal_refund` (`0310`) | Impiden cargar dos devoluciones del mismo pedido al negocio, o registran la que ya se envió. Un error en ellas se corrige con una migración nueva |
| El motivo de cancelación por rol, dentro de `advance_order` (`0306`) | Sin él, un negocio cancelaría un prepago verificado con un motivo que no devuelve el dinero (CAX-A2-006) |
| `create_manual_order_idempotently` y sus claves (`0311`) | La API la necesita para crear pedidos manuales, y un reintento devuelve el mismo pedido |
| `session_id` en `push_subscriptions` y `push_devices` (`0312`) | Sin ella, la API de esta entrega no puede activar los avisos |
| Los cargos, las capturas y los pedidos cerrados | Son hechos de dinero |
| `payment_block_window_hours`, `validationMinutes` o un permiso de tabla, si alguien los cambió después | La reversión no pisa un cambio posterior: lo dice con un NOTICE |

**Qué se reabre:**

- Dos cargos a la vez pueden dejar el saldo atrasado hasta el siguiente recálculo (`0308`).
- Una sesión de admin vuelve a poder escribir tablas del servidor (`0307`).
- El no-show de un pedido con entrega vuelve a ponerle falta al cliente aunque el pago estuviera confirmado: el pago único **y también el
  prepago ya verificado** (`0306`). Con el recojo no pasa: esa regla es anterior y se queda.
- Un «soltar» que llega tarde vuelve a poder quitarle el pedido al motorizado que siguió con él (`0306`).
- Una cuenta con un pago rechazado sin resolver puede volver a pedir (`0304`).
- Dos envíos a la vez del mismo cliente vuelven a poder crear dos pedidos en el mismo restaurante (`0304`).
- `validationMinutes` vuelve al valor que tenía antes de la `0305`, si nadie lo cambió después: el negocio puede quedarse con
  menos de 8 minutos para validar.

## Recuperar

1. Anota `select value -> 'validationMinutes' from public.app_settings where key = 'timers';`. La `0305` lo vuelve a
   poner en 8: si alguien había elegido otro valor, hay que reponerlo después.
2. En una rama nueva, con el número siguiente. Pásala por Codex y aplícala con `supabase db push`:

   ```bash
   node scripts/version-final-recuperacion.mjs armar recuperar 0320
   ```

3. Comprueba, solo lectura, que `has_function_privilege('service_role', 'public.confirm_delivery_payment(uuid,uuid)',
   'execute')` da **`false`**: todo repuesto y la confirmación apagada. Lo normal es encender el mismo día. **Mientras siga apagada vale lo mismo que con el freno:** un pago
   por adelantado que llegue igual (alguien que guardó el número) no se puede confirmar y se cobraría dos veces, así que se repite la Lista 2
   de «Quien ya transfirió» cada 5 minutos en las horas de reparto, también para los pedidos nuevos. Si a las 17:00 del día siguiente no se puede
   encender, Jesús decide como en «Si solo se apagó: volver a encender».
4. Si, pese a lo de arriba, alguna app se había bajado, súbela: la API primero, luego motorizados y al final el panel.
5. **Comprueba que cada motorizado en turno cerró del todo la app y la volvió a abrir.** Este paso lo hace una persona: ni
   la base ni el script pueden verlo. Quien entre a turno después también tiene que abrirla de cero.
6. Solo entonces:

   ```bash
   node scripts/version-final-recuperacion.mjs armar encender 0321 --motorizados-renovados --recuperada 0320
   ```

   Antes, `supabase migration list` tiene que enseñar la `0320` en la columna del remoto. Aplícala con `supabase db push` y comprueba que la consulta del paso 3 ya da `true`. Si la `0306` no está aplicada, se niega.

**Si falla en cualquier punto**, la base queda como antes de ese push, con la confirmación apagada: no hay estado intermedio.

## Ensayo local

Va antes de `armar`, con la base local en la última migración del repo (`pnpm db:cycle`). Usa todas las del repo, también las
posteriores a la `0311`, y se niega si alguna no está revisada. No cubre las que estén en producción y no en el repo.

```bash
node scripts/db-lock.mjs run -- node scripts/version-final-recuperacion.mjs ensayar --log ../ensayo-version-final.log
pnpm db:cycle   # el ensayo deja cuatro migraciones de más en la base local (con la 0317, queda en la 0321)
```

El log es la evidencia que se adjunta a Codex: trae el commit, si había cambios sin confirmar, la versión de Postgres y de la
CLI, la huella de cada archivo y la salida cruda de cada `migration up`. Se repite sobre el commit final, sin cambios
pendientes, y se guarda fuera del repo.

Aplica los cuatro archivos desde una copia temporal con `supabase-go migration up --local` y comprueba: con una tabla
ocupada la reversión falla sin cambiar nada; si tarda más de 30 s, la base la corta; libre, entra; `encender` se niega con la
base revertida; con un error inducido en la última línea la recuperación no deja nada a medias; al recuperar, la
confirmación sigue apagada; y al encender, las funciones, los permisos, la configuración, las claves y los saldos quedan igual
que al empezar. Si dice que hay pagos únicos confirmados vivos, son restos de una corrida de tests interrumpida.

**Límites:** la API se prueba contra la base revertida; el APK, no: ninguna corrida ha usado un teléfono contra esa
combinación. Motorizados y el panel contra la base revertida se revisaron leyendo el código. `db push` no se ha ensayado
contra ningún remoto. En la CLI 2.109.1 `supabase db push` delega en `supabase-go`, el mismo programa que usa el ensayo, y
`supabase migration up` tiene otro motor. Con otra versión de la CLI, repite el ensayo antes.
