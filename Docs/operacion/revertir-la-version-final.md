# Revertir y recuperar la versión final (migraciones 0302–0311)

> Verificado: 2026-12-25 · base local (Supabase CLI 2.109.1, `supabase-go`), con `scripts/version-final-recuperacion.mjs ensayar` ·
> **nunca se ha ejecutado contra un remoto**

Para cuando las migraciones `0302`–`0311` ya están en producción y hay que quitarlas, o volver a ponerlas después. Las
reglas del pago viven en `Docs/producto/pagos/capacidad.md`; aquí solo está el cómo.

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
| `encender` | Devuelve el permiso de confirmar. Nada más | Lo último, con todos los motorizados en la app nueva |

**Por qué un solo archivo para las diez.** La CLI aplica cada archivo de `supabase/migrations/` en su propia transacción
y para en el primero que falla. Sueltas, entre la `0302` y la `0306` el negocio ya podría confirmar un pago único y sus
protecciones todavía no estarían: la entrega lo volvería a cobrar y la cancelación no lo devolvería. Las migraciones ya
aplicadas no se editan ni se borran del historial (no se usa `migration repair`).

**Por qué apagar y encender van aparte.** El motorizado con una app anterior a esta entrega no sabe que el negocio ya
confirmó un pago único y propone cobrarlo por Yape: el cliente pagaría dos veces. Desplegar no cambia la app ni la pestaña
que alguien ya tiene abierta. Con la confirmación apagada en la base, un panel abierto desde antes recibe «Por ahora no se
puede confirmar el pago desde aquí», sea cual sea su versión.

**Un archivo por push.** `supabase db push` aplica **todo** lo pendiente: arma cada archivo cuando toca, no los cuatro a
la vez. Para que `encender` no se cuele junto a `recuperar`, el script no lo escribe sin `--motorizados-renovados`.

**Si `armar` se niega** es porque hay migraciones posteriores a la `0311` que nadie ha revisado. Las pide todas, también las
que solo cambian un ajuste o un permiso, y dice qué nombra cada una de lo que el archivo repone. Míralas: si no cambian una
función, una restricción, un valor de `app_settings` o el permiso de una tabla que este archivo toque, repite con
`--revisada <número>` por cada una (queda escrito en el archivo). Si lo cambian, decide qué versión debe quedar y escribe esa
migración a mano. Ojo con las tablas creadas después: la `0307` les quita otra vez la escritura directa de `authenticated`.

## Revertir

**La API y motorizados NO se bajan.** Con el APK nuevo publicado, la API de `66658c34` no sirve: ese Android exige en
`prepay-info` `totalText`, `currency`, `proofOptional`, `canUploadProof`, `paymentProofStatus` y `paymentVerifiedAt`, y saca
el plazo del pedido de `currentWait`. No hace falta escribir otra versión: la API de esta entrega sirve contra la base
revertida. Lo prueba `api-contra-base-revertida.integration.test.ts` con la base revertida de verdad: cotizar, crear,
`prepay-info`, subir la captura, cancelar, seguimiento, historial y el pedido manual de la cajera. Lo que la base ya no conoce
(confirmar o rechazar un pago único y subir su captura) responde 409.

1. **Ensaya** (sección de abajo) y deja lista la primera migración, en una rama nueva, con el número siguiente al último:

   ```bash
   node scripts/version-final-recuperacion.mjs armar apagar 0312
   ```

   Pásala por Codex y aplícala con `supabase db push`. Solo quita un permiso: no frena los pedidos. Desde aquí nadie confirma
   un pago único; los que ya estaban confirmados siguen su camino.
2. **Vacía los pagos únicos confirmados** (entrega o cancelación), hasta que esta consulta, de solo lectura, no devuelva
   filas:

   ```sql
   select short_id, status from public.orders
    where payment_intent = 'pending_yape' and payment_verified_at is not null
      and status not in ('delivered', 'cancelled');
   ```

3. Arma la reversión, pásala por Codex, **repite la consulta** y aplícala con `supabase db push`:

   ```bash
   node scripts/version-final-recuperacion.mjs armar revertir 0313
   ```

   Si quedara algún pago confirmado vivo, se niega y dice cuál.
4. Comprueba, solo lectura: `to_regprocedure('public.confirm_delivery_payment(uuid,uuid)')` da NULL.
5. Las apps:

   | App | Qué se hace |
   |---|---|
   | API | Se queda en esta versión |
   | Motorizados | Se queda en esta versión |
   | Panel de negocios | Puede quedarse: el botón de confirmar responde el aviso de arriba. Bajarlo solo lo esconde |
   | Admin y web del cliente | No se tocan |

**Si falla**, no cambió nada y no queda registrada. Con `lock timeout`, `could not obtain lock` (55P03) o `transaction
timeout`, algo estaba en uso: espera un minuto y repite el mismo push. Con `No se revierte…`, resuelve lo que dice el mensaje.

### Qué se queda aunque se revierta todo

| Se queda | Por qué |
|---|---|
| `handle_prepaid_refund_on_cancel` (`0306`), `resolve_fraud_claim`, `resolve_appeal` y `register_appeal_refund` (`0310`) | Impiden cargar dos devoluciones del mismo pedido al negocio, o registran la que ya se envió. Un error en ellas se corrige con una migración nueva |
| El motivo de cancelación por rol, dentro de `advance_order` (`0306`) | Sin él, un negocio cancelaría un prepago verificado con un motivo que no devuelve el dinero (CAX-A2-006) |
| `create_manual_order_idempotently` y sus claves (`0311`) | La API la necesita para crear pedidos manuales, y un reintento devuelve el mismo pedido |
| Los cargos, las capturas y los pedidos cerrados | Son hechos de dinero |
| `payment_block_window_hours`, `validationMinutes` o un permiso de tabla, si alguien los cambió después | La reversión no pisa un cambio posterior: lo dice con un NOTICE |

**Qué se reabre:** dos cargos a la vez pueden dejar el saldo atrasado hasta el siguiente recálculo (`0308`) y una sesión de
admin vuelve a poder escribir tablas del servidor (`0307`). En la app, `prepay-info` de un pago único sigue diciendo que se
puede subir captura, y al intentarlo responde 409: esa captura es opcional y el pedido sigue.

## Recuperar

1. Anota `select value -> 'validationMinutes' from public.app_settings where key = 'timers';`. La `0305` lo vuelve a
   poner en 8: si alguien había elegido otro valor, hay que reponerlo después.
2. En una rama nueva, con el número siguiente. Pásala por Codex y aplícala con `supabase db push`:

   ```bash
   node scripts/version-final-recuperacion.mjs armar recuperar 0314
   ```

3. Comprueba, solo lectura, que `has_function_privilege('service_role', 'public.confirm_delivery_payment(uuid,uuid)',
   'execute')` da **`false`**: todo repuesto y la confirmación apagada. Se puede quedar así el tiempo que haga falta.
4. Si alguna app se había bajado, súbela: la API primero, luego motorizados y al final el panel.
5. **Comprueba que cada motorizado en turno cerró del todo la app y la volvió a abrir.** Este paso lo hace una persona: ni
   la base ni el script pueden verlo. Quien entre a turno después también tiene que abrirla de cero.
6. Solo entonces:

   ```bash
   node scripts/version-final-recuperacion.mjs armar encender 0315 --motorizados-renovados
   ```

   Aplícala con `supabase db push` y comprueba que la consulta del paso 3 ya da `true`. Si la `0306` no está aplicada, se niega.

**Si falla en cualquier punto**, la base queda como antes de ese push, con la confirmación apagada: no hay estado intermedio.

## Ensayo local

Va antes de `armar`, con la base local en la `0311` (`pnpm db:cycle` sin migraciones posteriores). No cubre ninguna
migración posterior a la `0311`: si las hay en producción, esa combinación se ensaya aparte.

```bash
node scripts/db-lock.mjs run -- node scripts/version-final-recuperacion.mjs ensayar --log ../ensayo-version-final.log
pnpm db:cycle   # el ensayo deja cuatro migraciones de más en la base local (queda en la 0315)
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
