# Retención de datos: plazos, purga diaria y borrado manual

> Verificado: 2026-11-14 · contra `feat/retencion-plazos@11b811fe` (migraciones 0284–0286 sin aplicar; base local con `pnpm db:cycle`)

Runbook de los plazos de conservación que fijó Jesús el 2026-11-12. La política de privacidad solo
promete lo que esta página describe como **automático** o como **procedimiento manual con
responsable**. Si un plazo estuviera en «pendiente de decisión», la política no puede prometerlo todavía (hoy no hay ninguno).

- Mecanismo: migraciones `supabase/migrations/0284_los_datos_tienen_plazo_de_conservacion.sql` y `0285_la_caja_y_los_reclamos_tienen_plazo_de_conservacion.sql` (esta, de dinero), `0286_el_antifraude_solo_cuenta_lo_de_los_ultimos_24_meses.sql` y
  `0314_retention_waits_for_open_money.sql` (de dinero: la purga espera a que el dinero esté cerrado),
  módulo `packages/backend/src/modules/retention/` (`applyRetentionPolicy`) y job Inngest
  `apply-data-retention-cron` (`apps/api/lib/inngest/functions.ts`), todos los días a las **04:45 de
  Lima**. La purga de comprobantes de cuentas borradas (0269, 90 días) es otro job, a las 04:30.
- Plazos: `app_settings.data_retention` (jsonb, en meses). Se cambian ahí, sin desplegar. Si la clave
  falta o un valor no es un entero entre 1 y 1200, esa categoría **no se toca** (falla cerrada).
- Cómo se cuenta: en días de Lima. Vence lo ocurrido **antes** del día de corte (hoy en Lima menos el
  plazo); lo del mismo día de corte se queda hasta el día siguiente.
- Ninguna purga toca importes, estados ni fechas de negocio, ni borra filas de dinero (invariante 9). El plazo de caja está en años (`cashRecordsYears`, 1 a 100).

- **La evidencia espera al dinero (0314, CAX-BS-001).** El plazo se cuenta desde lo último que pasó, no desde que se creó la
  fila, y no corre mientras el pedido tenga una devolución (`refund_charge` en `business_charges`) por cobrar al negocio.
  Cobrada, cuenta desde el cobro. Una comisión o un delivery pendientes no la retienen. **Pendiente de revisión de Jesús.**
- **Una cuenta borrada, igual (0317).** Jesús lo decidió el 2026-12-28. El comprobante de un pedido se borra 90 días después de lo
  último que pase: borrar la cuenta, cerrar el reclamo o la revisión, o cobrar la devolución al negocio. Mientras algo de eso siga
  abierto, se queda **solo ese archivo**; todo lo demás de la cuenta se borra a los 90 días, como siempre. «Abierto» es lo mismo que en
  la 0314, pero aquí solo cuentan una devolución o un reclamo (`retention_order_money_open`): una falta (`no_show`) o una petición de
  levantar un bloqueo (`strike_reactivation`) no retienen nada. Los demás tipos de reporte, sí. El plazo y la frase de la política
  (`packages/legal/content/privacidad.md`, §6) los aprobó Jesús el 2026-12-28; la migración sigue **pendiente de su revisión de dinero**.
  La frase no se publica en tindivo.com antes de que la 0317 esté aplicada en producción: con la 0269 sola, la política prometería algo
  que el sistema todavía no hace.
- **Límites de la 0317.** El primero está por consultar con Jesús:
  - Se guarda **solo el último intento** de captura del pedido, que es el que nombran el pedido y su reclamo. Los anteriores se van con
    lo demás. Si la disputa es por el primer pago, esa captura ya no está.
  - Un reclamo que se abre cuando el archivo ya se borró, o en los segundos en que se está borrando, llega tarde: no hay captura.
  - Cada cuenta en espera se vuelve a mirar cada noche. No le quita el turno a otra, pero alarga la corrida.
- **Si nunca se cierra, no se borra nunca.** No hay tope: borrar la prueba no salda la deuda. Lo cierra una persona, y por eso se
  revisa cada mes (abajo, «Comprobantes en espera»).

## Tabla de plazos

| Dato | Tabla y columnas | Plazo y desde cuándo | Qué pasa | Estado |
|---|---|---|---|---|
| Comentario de una reseña | `order_reviews.comment` | Al borrar la cuenta | Se borra; quedan nota y etiquetas, sin autor | Automático (`delete_customer_account`, 0284) |
| Comprobantes de una cuenta borrada | `orders.comprobante_prepago_url`, archivos de `payment-proofs` y `receipts` | 90 días desde lo más reciente entre el borrado, el cierre del reclamo y el cobro de la devolución | Se borran archivo y referencia, también en `reports.evidence_url`. El de un pedido con dinero abierto espera; el resto de la cuenta, no | Automático (0269 y 0317, 04:30; la 0317, **pendiente de revisión de Jesús**) |
| Incidentes antifraude revisados | `customer_incidents`: teléfono, referencia, descripción, `customer_user_id` | 24 meses desde el hecho o su revisión (lo más reciente) | Se anonimizan; el teléfono queda como `eliminado` (la columna no admite NULL). Un incidente sin revisar no se toca | Automático (`anonymize_old_customer_incidents`) |
| Reportes cerrados | `reports`: teléfono, descripción, nota de resolución, `customer_user_id`, evidencia | 24 meses desde el hecho, la resolución, la devolución o su cobro al negocio (lo más reciente) | Se anonimizan. La base va primero: en una transacción se quita la referencia y se inscribe la ruta de la imagen en una lápida; Storage se borra después, desde la lápida, salvo que otra fila use el archivo. Un reporte abierto, una apelación pendiente o en revisión, una devolución pendiente y una que el negocio todavía debe no se tocan. `refund_proof_path` se conserva (comprobante de dinero) | Automático (`list_report_retention_due` → `report_retention_apply` → borrado desde la lápida) |
| Restricciones del número levantadas o vencidas | `phone_restrictions` | 24 meses desde `lifted_at` o `until` (el más tardío) | Se eliminan. Una restricción activa nunca se toca | Automático (`purge_old_phone_restrictions`) |
| Eventos de la tienda | `store_events` | 13 meses desde `created_at` | Se eliminan | Automático (`purge_old_store_events`) |
| Registro de envío de avisos | `push_delivery_log` | 13 meses desde `at` | Se eliminan | Automático (`purge_old_push_delivery_log`) |
| Alertas de administración resueltas | `admin_alerts` | 13 meses desde `resolved_at` | Se eliminan; una alerta sin resolver no se toca | Automático (`purge_old_admin_alerts`) |
| Notas de liquidaciones de caja | `cash_settlements.dispute_note`, `resolution_note` | 5 años desde el 1 de enero siguiente a lo más reciente entre `created_at`, la disputa, la confirmación y la resolución (hora de Lima) | Se borran las notas; importes, estado y fechas se quedan. Una liquidación sin cerrar o en disputa no se toca | Automático (`anonymize_old_cash_settlement_notes`, 0285 y 0314; **pendiente de revisión de Jesús**) |
| Reclamos económicos antifraude | `fraud_coverage_claims`: `reason`, `resolution_note`, `evidence_url` | 5 años desde el 1 de enero siguiente a lo más reciente entre `created_at`, `resolved_at` y el cobro de la devolución (hora de Lima) | El motivo queda como `Dato eliminado`, se borran nota e imagen (la base primero, Storage después desde la lápida); el importe y el estado se quedan. Un reclamo pendiente, o con su devolución por cobrar, no se toca | Automático (`list_fraud_claim_retention_due` → `fraud_claim_retention_apply` → borrado desde la lápida, 0285 y 0314; **pendiente de revisión de Jesús**) |
| Strikes antifraude | `customer_strikes` | 24 meses desde `created_at` (`strikesMonths`) | Dejan de contar para el prepago y se anonimizan: teléfono → `eliminado`, sin referencia, coordenadas, cuenta ni pedido | Automático (`anonymize_old_customer_strikes`, 0286) |
| Directorio de la cajera | `address_directory` | 24 meses sin uso: lo último entre `last_used_at`, `updated_at` y `created_at` (`addressDirectoryMonths`) | Deja de hacer «confiable» al número y se elimina; los pedidos no se pierden (`ON DELETE SET NULL`) | Automático (`purge_old_address_directory`, 0286) |
| Historial de dueños del número | `phone_assignments` y sus `phone_transfer_challenges` | 24 meses desde `ended_at` (`phoneAssignmentsMonths`) | La asignación terminada deja de contar y se elimina con sus desafíos. Una asignación abierta nunca se toca | Automático (`purge_old_phone_assignments`, 0286) |
| Solicitudes de soporte y de derechos ARCO | Fuera de la base (WhatsApp de soporte) | 2 años desde la respuesta | Borrado manual | Manual (procedimiento abajo) |

### Imágenes: la base primero, Storage después, con lápida (0284)

Por cada fila vencida con imagen propia, `report_retention_apply` / `fraud_claim_retention_apply` hacen en UNA
transacción, con la fila bloqueada: revalidar que sigue vencida, quitar la referencia e inscribir la ruta en
`retention_storage_tombstones`. Un trigger (`retention_guard_ref`) impide que cualquier fila adopte una ruta con
lápida (comprobante del pedido, evidencia, comprobante de devolución, reclamo), tarde lo que tarde el borrado. El job
borra en Storage las rutas pendientes y marca `deleted_at`; si falla, la lápida queda pendiente y la corrida
siguiente la reintenta. `created_at` de `reports`, `customer_incidents`, `fraud_coverage_claims` y
`cash_settlements` es inmutable (trigger). Para ver lo pendiente:
`select count(*) from retention_storage_tombstones where deleted_at is null` (con el rol postgres: ningún rol de la
API tiene acceso a la tabla).

### Ventana de 24 meses del antifraude (0286)

Jesús decidió el 2026-11-12 que el antifraude solo cuenta lo de los últimos 24 meses, y aceptó que eso
**cambie a quién se le exige pago adelantado**:

- Quien tuvo strikes hace más de 24 meses vuelve a poder pagar contra entrega.
- Un número que solo era confiable por una fila del directorio sin uso en 24 meses pasa a `no_history`
  (pago adelantado o validación por GPS).
- La asignación terminada de un dueño anterior protege a quien recicla el número mientras haya terminado
  dentro de la ventana; pasada, el nuevo dueño puede ganar confianza por el historial del teléfono.

`customer_requires_prepayment` y `customer_contraentrega_decision` cuentan solo lo que cae dentro de la
ventana; la purga diaria quita lo que la pasa. La regla de validación de `create_customer_order` y
`refresh_customer_profile_risk` no llevan ventana propia: quedan coherentes por la purga (desfase máximo
de un día). Si una clave de `data_retention` falta o es inválida, esa ventana no excluye nada y esa tabla
no se purga (falla cerrada: se cuenta todo, como antes de la 0286).

## Solicitudes de soporte y de derechos ARCO (manual)

Las solicitudes llegan por el **WhatsApp de soporte** (política de privacidad, §5). No se guardan en
la base de Tindivo.

- **Responsable:** Jesús (dueño), o quien él designe por escrito.
- **Qué se borra:** el chat de la solicitud en el WhatsApp de soporte (mensajes, audios, imágenes y
  documentos adjuntos, como fotos del DNI) y cualquier copia: capturas en el teléfono o en la PC,
  notas, hojas de cálculo o correos reenviados.
- **Cuándo:** 2 años después de la última respuesta de Tindivo en esa solicitud. Revisión el **primer
  día hábil de cada mes**: se borran las solicitudes cuya última respuesta tenga más de 2 años.
- **Cómo:**
  1. En WhatsApp Business, abrir el chat y comprobar la fecha de la última respuesta.
  2. Si pasó el plazo, sin exportar el chat: «Vaciar chat» incluyendo multimedia y, si ya no hay
     relación activa con la persona, «Eliminar chat».
  3. Borrar del teléfono y de la PC las capturas o archivos de esa solicitud (galería, Descargas,
     carpeta de WhatsApp).
  4. Anotar en el registro mensual: fecha de la revisión, cuántas solicitudes se borraron y quién lo
     hizo. **Sin** nombres ni teléfonos: el registro no puede volver a guardar el dato.
- **Excepción:** si hay un reclamo o un proceso legal abierto sobre esa solicitud, se conserva hasta
  que se cierre y se anota el motivo en el registro.

## Cómo se comprueba que la purga corre

1. **Inngest:** en el panel de Inngest, la función `apply-data-retention-cron` debe tener una corrida
   por día, a las 04:45 de Lima, en estado `Completed`. Su resultado es un resumen por categoría:
   `{ rows, files, pending, failed }`.
2. **Logs:** el módulo `retention` deja una línea `data_retention_category_done` por categoría con los
   conteos, y `data_retention_category_failed` o `data_retention_row_failed` si algo falló (solo el
   tipo de error: nunca ids, rutas ni mensajes). `failed > 0` dos días seguidos en la misma categoría
   es un incidente: revisar la base o Storage.
3. **`pending` en `reports`:** filas anonimizadas cuya evidencia es una URL externa que la purga no
   puede borrar. Revisarlas a mano:
   ```sql
   select id, evidence_url from public.reports
   where evidence_url is not null and position('://' in evidence_url) > 0
     and customer_phone is null and description is null and customer_user_id is null;
   ```
4. **Nada vencido sin tocar** (con `service_role` o en el editor de solo lectura): cada consulta debe
   dar 0 al día siguiente de una corrida sin fallos.
   ```sql
   select count(*) from public.store_events where created_at < public.retention_cutoff('storeEventsMonths');
   select count(*) from public.push_delivery_log where "at" < public.retention_cutoff('pushDeliveryLogMonths');
   select count(*) from public.admin_alerts
    where resolved_at < public.retention_cutoff('adminAlertsMonths');
   select count(*) from public.phone_restrictions
    where (lifted_at is not null or "until" <= now())
      and greatest(lifted_at, "until") < public.retention_cutoff('phoneRestrictionsMonths');
   select count(*) from public.customer_incidents
    where reviewed_at is not null and customer_phone <> 'eliminado'
      and greatest(created_at, reviewed_at) < public.retention_cutoff('customerIncidentsMonths');
   select count(*) from public.reports r
    where public.retention_report_due(r, public.retention_cutoff('reportsMonths'));
   ```
   El job procesa como mucho 10 000 filas por categoría de lote y 1000 reportes por corrida: el primer
   día en producción puede quedar resto, que sale en los días siguientes.
5. **Comprobantes en espera (0317), el primer día hábil de cada mes.** En `purge-deleted-account-proofs-cron`, `waiting` dice cuántas
   cuentas esperan. Esta consulta, de solo lectura, da una fila por captura en espera y dice qué falta cerrar; cada una se resuelve en el
   panel, no aquí. Si sale sin pedido, la nombra un reporte cuyo pedido ya no existe:
   ```sql
   select u.deleted_at::date as cuenta_borrada, k.name as archivo, o.short_id, b.name as negocio,
          (select string_agg('S/ ' || c.amount || ' ' || c.status, ', ') from public.business_charges c
            where c.order_id = o.id and c.charge_type = 'refund_charge') as devolucion,
          (select string_agg(f.status::text, ', ') from public.fraud_coverage_claims f where f.order_id = o.id) as reclamo,
          (select string_agg(r.type || ' ' || r.status, ', ') from public.reports r
            where (r.order_id = o.id or r.evidence_url = k.name) and r.type not in ('no_show', 'strike_reactivation')) as revision
     from public.users u
     cross join lateral public.proof_purge_kept(u.id) k
     cross join lateral (
       select ord.id from public.orders ord where ord.comprobante_prepago_url = k.name
       union select r.order_id from public.reports r where r.evidence_url = k.name
       union select c.order_id from public.fraud_coverage_claims c where c.evidence_url = k.name
     ) e
     left join public.orders o on o.id = e.id
     left join public.businesses b on b.id = o.business_id
    where u.deleted_at is not null and u.proofs_purged_at is null and public.proof_purge_precheck(u.id) = 'ok'
    order by u.deleted_at, k.name;
   ```
6. **Pruebas:** `apps/api/lib/__tests__/data-retention.integration.test.ts`, `deleted-account-open-money.integration.test.ts` y
   `apps/api/lib/__tests__/retention-open-money.integration.test.ts` (base local, `pnpm db:cycle`)
   y `packages/backend/src/modules/retention/application/apply-retention-policy.test.ts`.
