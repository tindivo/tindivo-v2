# Conclusión común · Backend REST para las apps nativas y squash de migraciones

> Verificado: 2026-11-19 (solo la fila «Sesión» del §1, contra `D-54` y `D-65`)
> Estado: **en ejecución** · Aprobado por Jesús el 2026-10-10 (conversación con Claude Code: «oka») · Alcance: el
> contrato entre las apps nativas y la API, y el orden del paso 0. Debate: `archive/movil:Docs/trabajo/movil/debate-rest/`
> Debate Claude + Codex, 2026-10-07/08, sobre `develop` en `0306918` y `tindivo-prod` en la migración 0247. Tres
> rondas, y una consulta de solo lectura a la base viva para cerrar lo que el código no mostraba. **Esta conclusión
> manda sobre `archive/movil:Docs/trabajo/movil/06-contrato-rest-movil.md`** donde discrepen.

## En cinco líneas

1. **La API REST (`/api/v1`) es el contrato del dominio de las apps nativas.** No se crea una API móvil aparte ni se
   reescribe el dominio en SQL: las RPC siguen siendo la autoridad.
2. **Antes que nada, corregir la carrera del comprobante y la recuperación idempotente, y acordar límites del bucket de
   comprobantes.** Son riesgos presentes en producción. No hay incidente observado de resurrección; para los demás
   hallazgos no se ha acreditado que no haya habido incidentes.
3. **La compatibilidad (versión de app, `/config`, cliente obsoleto) va antes del primer build distribuido**, aunque
   sea a pruebas internas.
4. **Las optimizaciones (JWT local, región) se miden antes de decidirse.** No son requisito para construir las rutas.
5. **Squash de migraciones: todavía no.** Primero, una foto legible del estado actual y una CI que reconstruya la base.
   El squash se decide con un ensayo delante.

## 1. La arquitectura acordada

| Pieza | Frontera |
|---|---|
| **Datos y acciones del negocio** (catálogo, cotización, pedidos, Entregas, Store, perfil, direcciones, reseñas) | **Solo REST.** Las apps no leen ni escriben tablas ni RPC de Supabase |
| **Sesión** | Auth por REST (`token?grant_type=id_token` para Google y Apple; renovación con el refresh token), sin SDK de Supabase, detrás de `SessionStore`/`AuthBackend` con refresco único (CLI-7); `D-54` (Android) y `D-65` (iOS) en `decisiones.md`. El token viaja como `Authorization: Bearer` |
| **Tiempo real** | Push nativo como canal principal; Realtime solo como aviso de «algo cambió», y la app vuelve a pedir por REST. Recuperación al reconectar y al volver al primer plano |
| **Archivos** (comprobante) | Carga autorizada por el servidor; el servidor comprueba propiedad, tipo, tamaño y asociación al pedido, y el archivo **no puede cambiar** una vez registrado |
| **Autorización** | La de verdad se comprueba **dentro de la operación** (rol vigente y propiedad o asignación del recurso). Un *claim* del token orienta, no autoriza. **Las lecturas privadas también verifican permisos efectivos.** Recibir `p_actor_user_id` no prueba autorización: cada RPC debe validarla |
| **Respuestas** | Rutas nuevas con `{ data }`; las rutas vigentes conservan su forma (`raw()`, `204`) y se documentan tal cual en OpenAPI. Errores RFC 9457 con **códigos de razón estables añadidos**, sin retirar los vigentes |

**Ajuste al análisis del 2026-09-20 (`04-decisiones-abiertas.md` §3.1, opción C mixta):** queda sustituido. Mantener
vistas o RPC públicas **además** de REST no garantiza ahorrar mantenimiento, y aquí recomendamos una sola superficie del
dominio; y direcciones, catálogo y nulabilidad también
rompen una app instalada, no solo dinero y estados. Negocios Android necesita las mismas garantías de compatibilidad
que Customer, aunque su documentación pueda ser más corta.

## 2. Lo que encontramos y está confirmado

| # | Hallazgo | Evidencia | Estado |
|---|---|---|---|
| H-1 | **El comprobante puede devolver a `validando` un pedido recién cancelado.** La ruta lee `awaiting_payment` y después actualiza solo por `id`, sin repetir el estado ni comprobar errores; el cron `auto-cancel-prepay-timeout` llama a `cancel_expired_prepay_orders` cada minuto (`* * * * *`, `cron.job` en prod) | `apps/api/app/api/v1/customer/orders/[id]/prepay-proof/route.ts:32-65`; los 10 triggers vivos de `orders` no validan transiciones (consulta de Claude a `pg_trigger` en prod) | **Carrera confirmada, sin incidente observado** (0 pedidos con `cancelled_at` fuera de `cancelled`). No se sabe su frecuencia |
| H-2 | **El evento del comprobante no pasa por el outbox.** La ruta no lo inserta y avisa por Inngest *best-effort*; ningún trigger cubre ese evento: `handle_orders_outbox_events` sí escribe en `outbox_events`, pero solo la cancelación por `proof_rejected_final` | Definición viva de `handle_orders_outbox_events` y `pg_proc` (consulta de Claude en prod); `apps/api/app/api/v1/customer/orders/[id]/prepay-proof/route.ts:56-73` | Confirmado |
| H-3 | **La idempotencia no es atómica con el pedido.** Si la función cae tras crear el pedido, la clave queda `reserved` hasta la purga diaria posterior a sus 24 h; mientras tanto, los reintentos reciben 409, y **tras la purga un reintento podría crear otro pedido** | `apps/api/lib/http/idempotency.ts:45-85`; cron `prune-idempotency-keys` en prod | Confirmado |
| H-4 | **La reproducción de un pedido ya creado va después de guards cambiantes** (teléfono, tope de contraentrega) y **no filtra por usuario**; la clave primaria es `(key, scope)` | `apps/api/app/api/v1/customer/orders/route.ts:45-183`; `supabase/migrations/0002_tables.sql:617-627` | Confirmado |
| H-5 | **`payment-proofs` sin límite de tamaño ni de tipo**, y los comprobantes se pueden sobrescribir | `storage.buckets` en prod (consulta de Claude); `supabase/migrations/0060_storage_proofs_update_policy.sql:5-14` | Confirmado |
| H-6 | **El customer depende de Supabase directo**: 65 llamadas, 16 de ellas escrituras (direcciones, perfil, términos, reseñas), y guardar una dirección predeterminada son dos escrituras no atómicas | Recuento y clasificación de Claude sobre el grep de `apps/customer`; `apps/customer/lib/address-save.ts:73-111` | Confirmado |
| H-7 | **El checkout calcula dinero y elegibilidad en React**, y la ruta de crear pedido recalcula subtotal y envío en TypeScript, aparte de la RPC | `apps/customer/features/checkout/hooks/use-checkout-state.ts:332-599`; `apps/api/app/api/v1/customer/orders/route.ts:115-175` | Confirmado |
| H-8 | **Errores sin razón estable**: códigos genéricos y clasificación por regex sobre el mensaje; Entregas tiene prefijos estables y la API los pierde | `apps/api/lib/http/rpc-error.ts:8-51`; `apps/api/app/api/v1/customer/courier-orders/route.ts:19-35` | Confirmado |
| H-9 | **Sin OpenAPI, sin versión de cliente, sin `/config`; CI no corre integración ni reconstruye la base** | Inventario de rutas; `.github/workflows/ci.yml:52-99` | Confirmado |
| H-10 | **Base en Oregón (`us-west-2`), función en Virginia (`iad1`)**; `/health` midió 0,48-0,93 s desde Perú en seis peticiones (dos tandas: 0,61-0,93 y 0,48-0,84) | `pooler-url` de la CLI; cabecera `x-vercel-id` | Acreditado; **el efecto de moverla no está medido** |

## 3. El orden de trabajo

Cada paso deja producción funcionando, es compatible hacia atrás y los despliegues delicados van **fuera de
18:00-23:00**. Ningún paso se da por hecho sin sus pruebas.

| Paso | Qué | «Hecho» cuando… | Riesgo para prod |
|---|---|---|---|
| **0 · Corrección** | **(a)** Parche del comprobante: `UPDATE` condicionado por dueño, estado, intención e intento leído; comprobar error y filas afectadas; 409 y sin avisos si no cambia nada. **(b)** RPC transaccional del comprobante: bloqueo de fila, objeto existente y del pedido, evento al outbox en la misma transacción, archivo inmutable tras registrarlo, ruta por pedido e intento compatible con los existentes, reconfirmar el mismo archivo sin gastar intento. **(c)** Idempotencia: reproducción antes de los guards, aislada por usuario (en el *replay* y en el *wrapper*), y recuperación ligada al pedido creado (la clave guardada con el pedido, dentro de la RPC). **(d)** Límites de tamaño y tipo del bucket de comprobantes, **tras acordar formatos y probar archivos reales** | Pruebas de concurrencia con el vencimiento del plazo, de repetición de la misma confirmación y de fallo de escritura sin respuesta de éxito; se rechaza sobrescribir un archivo registrado. En idempotencia, las pruebas cubren restaurantes y Entregas, claves ajenas, payload distinto, fallo después del *commit* y antes de guardar la respuesta, purga y recuperación: repetir una creación confirmada recupera el resultado sin duplicarla. La corrección define **unicidad y retención** de las claves; no basta filtrar el *replay* | Medio: cambios transaccionales, por eso se hacen aditivos y con pruebas |
| **1 · Inventario y contrato actual** | Flujos de Customer **y Negocios Android** (restaurantes, Entregas, Store) mapeados a su ruta y a su autoridad de negocio; OpenAPI del contrato **tal como es hoy**, con ejemplos; **integración automatizada en CI** contra una base aislada | El OpenAPI genera modelos que compilan en Swift y Kotlin, y CI corre la suite de integración | Nulo |
| **2 · Compatibilidad mínima** | Cabeceras de plataforma, app y build (CORS ampliado); `GET /config` siempre accesible; respuesta de cliente obsoleto **con mínimos independientes por app y plataforma**; clientes web sin cabeceras siguen funcionando; códigos de razón estables añadidos | Pruebas automatizadas: mínimos independientes por app y plataforma, `/config` accesible sin sesión, versión vieja recibe el error documentado y las peticiones web sin cabeceras pasan | Bajo |
| **3 · Rutas que faltan** | `POST /customer/checkout/quote` (reutiliza los predicados SQL; crear pedido vuelve a validar; sin exponer señales antifraude; avisa si cambió antes de confirmar), perfil, direcciones atómicas, historial de pedidos y entregas, reseñas, lugares del mapa y directorio; tiempo del servidor para la disponibilidad de platos | Cada ruta con prueba de integración y en OpenAPI | Bajo: rutas nuevas |
| **2-3 · Recorrido nativo temprano** | Un recorrido pequeño en Swift y Kotlin: sesión y renovación, catálogo, cotización, pedido con pérdida de red, vuelta al primer plano | Funciona en un Android y un iPhone reales | Bajo (entorno aislado) |
| **4 · Auth y región** | Medir antes: TTL efectivo, renovación, cierre de sesión, revocación y bloqueo con una configuración igual a la de producción. Después decidir verificación local del JWT, dónde se mantiene `getUser` (incluidas las acciones de Negocios) y la región según el plan de Vercel | Decisión tomada con mediciones antes y después | Medio si se cambia auth; nulo mientras se mide |
| **5 · Avisos nativos** | Registro de dispositivos APNs/FCM y envío desde el outbox con reintentos, **manteniendo Web Push** | Probado el registro, la rotación del token, la baja y el cambio de usuario en el mismo aparato, y el reintento del envío; un pedido de prueba avisa en Android y en iPhone | Bajo |
| **6 · La PWA se muda** | El customer deja de leer y escribir Supabase directo, por partes | Ningún acceso directo al dominio; las excepciones autorizadas de Storage y Realtime están inventariadas; e2e verde. Un grep vacío no demuestra por sí solo equivalencia funcional | Medio: cambia la web en uso |
| **7 · Publicación** | Recorrido completo, borrado de cuenta, Sign in with Apple, textos legales | Requisitos vigentes de App Store y Google Play identificados uno por uno y verificados; no se declara cumplimiento genérico | Bajo |

**La operación real ayuda a validar el contrato (paso 6), pero no sustituye las pruebas** de los pasos 0-3.

## 4. Squash de migraciones

**El problema es real:** 246 migraciones, 54 073 líneas, 78 rollbacks. `create_customer_order` se redefine 36 veces y
`cancel_expired_prepay_orders` aparece en 13 ficheros (`grep -l` de Claude; coincide por casualidad con los 13 que usan `cron.schedule`): para saber cómo es hoy una función hay que encontrar su
última versión.

**Postura común: el squash no es la primera respuesta.** El objetivo real (que un agente lea el estado actual) lo
resuelve mejor una foto legible, sin tocar el historial ni producción.

1. **Foto del estado actual por objeto** (tablas, funciones, políticas, triggers, grants), con fecha y procedencia
   (prod frente a reconstrucción local) y un índice por dominio. Antes de añadir ficheros, revisar
   `schema_paths = ["./migrations"]` de `supabase/config.toml`, que la CLI podría leer.
2. **CI que reconstruya la base** desde migraciones (hoy no lo hace) y la compare con la foto. La comparación cubre
   también **cron, grants, Auth, Storage y Realtime**, no solo `public`, con exclusiones explícitas para las
   diferencias legítimas de entorno. Una diferencia sin explicar es un hallazgo.
3. **Inventario de datos** que separe datos iniciales, valores operativos y datos personales, e indique para cada
   uno si exige **presencia**, **valor exacto** o **validación semántica**. Comparar solo claves de `app_settings`
   no basta.
4. **Solo entonces, un ensayo de compactación en una rama**, con la versión de la CLI fijada: base nueva desde la
   línea base frente a base reconstruida desde el historial, actualización de una base existente y reconciliación
   del historial ensayada. **La línea base nunca se ejecuta sobre producción**, y el historial, los rollbacks y la
   correspondencia de versiones se conservan en git (hay 764 coincidencias de números con formato de migración en archivos TypeScript/TSX, muchas de ellas comentarios que explican el porqué).
5. **Jesús decide** si compactar, con el ensayo delante.

Mientras tanto, se corrige la documentación contradictoria: `supabase/config.toml:2` dice que las migraciones se
aplican por MCP y `CLAUDE.md` exige la CLI (manda la CLI).

## 5. Lo que NO afirmamos y NO hacemos

- No hay una «latencia mínima universal» medida, ni está probado que mover la región sea gratis o cuánto ahorra.
- No está probado que `getUser` detecte al instante una sesión revocada.
- La carrera del comprobante **no ha causado un incidente observado**. Es un defecto confirmado, no un incidente.
- No hay una receta definitiva de `migration repair`.
- No se crea `/api/mobile/v1` ni `/api/v2` para cambios aditivos, no se reescribe el dominio, no se mete un ORM, no se
  retiran de golpe los accesos de la PWA y no se construye un agregador de home sin medición.

## 6. Lo que decide Jesús

| # | Decisión | Lo que recomendamos |
|---|---|---|
| D-21 | Superficie de las apps | **REST como contrato del dominio** con las fronteras del §1 (sustituye a la opción C) |
| D-38 | La PWA se muda al mismo contrato | Sí, gradualmente (paso 6) |
| D-39 | Representación del dinero en campos **nuevos** | Decimal como cadena (`"12.50"`) con moneda explícita; los campos existentes no cambian de tipo en silencio |
| D-40 | Formatos y tamaño máximo de los comprobantes | Por acordar tras revisar el flujo actual y probar archivos reales (fotos de Yape/Plin, capturas). **Decidido el 2026-10-09 (Jesús lo delegó en Claude):** JPEG, PNG, WebP y HEIC/HEIF, 15 MB, el mismo tope que la app ya aplica (`MAX_INPUT_BYTES`); en prod, el más pesado de 56 comprobantes mide 1,4 MB |
| D-41 | Política de versiones | Mínimos independientes para Negocios Android, Customer Android y Customer iOS |
| D-42 | Squash | Decidir tras el ensayo del §4 |
| D-43 | Empezar el paso 0 | Aprobar el arranque. Precondición operativa, no decisión: un entorno aislado disponible para pruebas (Supabase local encendido) |

## 7. Cómo se llegó aquí

| Archivo | Qué es |
|---|---|
| `archive/movil:Docs/trabajo/movil/debate-rest/01-claude.md` · `archive/movil:Docs/trabajo/movil/06-contrato-rest-movil.md` | Apertura de Claude, escrita sin leer a Codex |
| `archive/movil:Docs/trabajo/movil/debate-rest/00-codex-apertura-sin-acceso.md` | Primera apertura de Codex, sin acceso al repo: su sandbox de Windows rechazaba todos los comandos |
| `archive/movil:Docs/trabajo/movil/debate-rest/01-codex.md` | Apertura de Codex con un paquete de evidencia cruda (código y salidas de comandos, sin la postura de Claude). Encontró H-1, H-3 y H-4 |
| `archive/movil:Docs/trabajo/movil/debate-rest/02-claude.md` · `archive/movil:Docs/trabajo/movil/debate-rest/02-codex.md` | Réplicas. Codex corrige «atascada para siempre» y detecta H-2 |
| `archive/movil:Docs/trabajo/movil/debate-rest/03-claude.md` · `archive/movil:Docs/trabajo/movil/debate-rest/03-codex.md` | Ronda con la base viva (solo lectura). Codex firma con cambios; sin desacuerdos de fondo |
| `archive/movil:Docs/trabajo/movil/debate-rest/04-codex-auditoria.md` | Auditoría de esta conclusión por Codex |

## 8. Ampliaciones aditivas del contrato v1

Todas son aditivas (API-3): ninguna retira un campo, un código ni una ruta. Una sola exige algo nuevo en la petición:
`POST /business/orders` pide `Idempotency-Key`, que el panel ya enviaba. **La forma exacta manda en el OpenAPI**
(`packages/contracts/openapi/v1.json`, que genera los modelos de Kotlin y Swift); esta tabla dice qué resuelve cada una
y dónde se decidió.

| Qué | Para qué | Reglas que la app debe respetar | Origen |
|---|---|---|---|
| **Bloque `payment` en `POST /customer/checkout/quote`** | La app pinta los métodos de pago que el servidor aceptará, sin recalcular la regla | `options` llega en orden y cada una trae `available` y `unavailableReason` (`prepay_required`, `exceeds_threshold`, `unverified`; `pickup_later` ya no se emite desde `0283`, pero sigue en el enum). `unverified`: falló una lectura del servidor y no se atribuye al cliente. `prepay_required` **no distingue** riesgo de falta de historial (antifraude). Solo al cliente de confianza (`trusted`) con alguna opción al recibir disponible (`pending_cash` o `pending_yape`) **y con los importes ciertos** (la tarifa del envío se leyó sin fallos, y esa tarifa y el umbral de prepago, si está configurado, vienen en un formato que la API y la base leen igual; la app no lo calcula: pinta las opciones que lleguen) la lista **no le trae `prepaid`**. Si los importes no son ciertos, `prepaid` viene junto a las de al recibir, aunque estén disponibles, y la creación decide. Al cliente sin historial (`no_history`) sí se la trae, junto a las dos de al recibir: sin GPS dentro de San Jacinto la creación le exige prepago. Cuando el servidor obliga a prepagar (riesgo, umbral, ajustes dudosos o recojo), `prepaid` sale como siempre. `POST /customer/orders` con `prepaid` de un confiable se sigue aceptando (API-3). `cash` trae `maxBill`, `maxChange` y `step` como cadenas decimales (D-39), o `null` si no hay efectivo o es un recojo. Crear el pedido **vuelve a validar**: la cotización orienta, no autoriza | PR #121 |
| **`pickupTiming` (`now` / `later`)** en la cotización y en `POST /customer/orders` | Cuándo recoge el cliente | Solo vale con `pickup`; con `delivery` es 422. **Un recojo siempre va prepagado** (`0283`, revisa `0223`): el recojo solo ofrece `prepaid`, y otro método es 422 `validation_error` («Un recojo se paga por adelantado…»). En caja no se declara billete | PR #124 · `DECISIONS.md` «Un recojo siempre va prepagado (`0283`)» |
| **`reason` en el Problem Details de un pedido rechazado** (miembro de extensión, aditivo; `POST /customer/orders` y `POST /customer/checkout/quote`) | La app decide por `reason`, nunca por el texto de `detail` | El `code` y el HTTP del rechazo **no cambian** (`validation_error` 422, `forbidden` 403, `conflict` 409, como antes): `reason` se suma al cuerpo y un cliente que no lo conoce lo ignora. Valores: `account_blocked` (cuenta o número bloqueados, «Por razones operativas…»); `prepay_required` (hay que pagar por adelantado: primer pedido, total sobre el umbral o recojo; llega en el 422 de la RPC y en el 403 de las guardias previas de la ruta); `item_unavailable` (plato no disponible o fuera de turno); `business_unavailable` (negocio inactivo o bloqueado, 409); `out_of_coverage` (dirección fuera de la zona); `cash_amount_invalid` (el monto no cubre, billete máximo o vuelto). El resto de rechazos no lleva `reason`. Una `reason` que la app no conoce no decide nada: se trata como si no viniera (decide el `code`, y el respaldo por texto de un servidor anterior). Un **`code`** desconocido sigue mostrando el mensaje genérico (CLI-2) | Revisión del checkout 2026-12-07 (A3 H1/H2; revisión ajena H4/H6/H7) · `PROBLEM_REASONS` en `packages/contracts/src/errors.ts` |
| **409 `payment_blocked` con `blockingShortId` en `POST /customer/orders`** (PB-1; aditivo) | La cuenta tiene un pedido cancelado por el 2.º rechazo del comprobante sin resolver y el servidor no le deja pedir otro, en ningún negocio ni con ningún método | `code: conflict` (409), `reason: payment_blocked` y `blockingShortId` (el `short_id` del pedido que bloquea), más `blockingOrderId` (su UUID, para abrirlo con `GET /customer/orders/{id}`; opcional: solo va si el pedido es de la cuenta de la sesión, y la app debe seguir funcionando sin él). Bloquea mientras (i) no pasen `app_settings.payment_block_window_hours` (24) desde la cancelación sin apelación, (ii) la apelación esté `pending` o `in_review`, o (iii) esté aprobada con la devolución `pending`; una apelación rechazada o con la devolución completada no bloquea. La app muestra la vista de bloqueo con ese `short_id` (CUS-CHK-019) y no reintenta: el bloqueo lo decide el servidor (CUS-PAY-008). Una app que no conoce la `reason` muestra el `detail` del 409 | Decisión de Jesús 2026-12-19 (PB-1, opción a) · `0304_un_pago_rechazado_sin_resolver_no_deja_pedir_otro.sql` · `PaymentBlockedError` en `packages/core` |
| **`GET /customer/orders/attempts/{key}`** | Si se pierde la respuesta de crear pedido (red, 5xx, proceso muerto), saber si esa `Idempotency-Key` ya creó el pedido **antes** de reenviar | `created` → el pedido existe (`order` puede llegar `null` si no se pudo leer su código: **sigue existiendo**). `not_found` → no hay rastro **hoy**; una petición en vuelo aún puede crearlo, y pasada la retención se pierde el rastro (7 días: `creation_idempotency.expires_at`, `0250`; **plazo aprobado por Jesús el 2026-10-31**, `Docs/planes/migraciones/cola.md` C4a-d). `unknown` → no se sabe; se vuelve a consultar más tarde, **nunca** se trata como `not_found`. La clave de otro cliente es indistinguible de una inexistente | PR #123 (y #120 en Android) |
| **`POST /customer/orders/{id}/prepay-proof/upload-url`** | Subir el comprobante sin tocar Storage directamente (frontera de §1) | Devuelve `path`, `uploadUrl` (PUT de un solo uso que no sobrescribe), `token` y `expiresAt` (UTC). La foto se sube a `uploadUrl` y después se confirma con `POST /customer/orders/{id}/prepay-proof` enviando ese `path`. Formatos y tope de D-40 | PR #122 (`0282`) |
| **`supportWhatsapp` en `GET /public/config`** | La app abre el soporte por WhatsApp (`https://wa.me/<número>?text=…`) sin leer `app_settings` directamente (frontera de §1). Las apelaciones van solo por WhatsApp: la app no usa `POST /customer/orders/{id}/appeal` (Jesús, 2026-11-10) | Llega solo con dígitos, con el código de país (`^\d{9,15}$`), o `null` si `app_settings.support_whatsapp` falta o no es un número; con `null` o si la lectura falla, la app usa su número de respaldo (`TINDIVO_SUPPORT_WHATSAPP`, `packages/core/src/constants.ts`) | Rama `feat/android-pedido-acciones` |
| **`paymentProofStatus` en `GET /customer/orders/{id}`** | La app distingue un comprobante de pago rechazado de uno aún sin revisar (en un pedido `prepay_timeout` el estado del pedido no lo dice) | `pending`, `verified`, `rejected` o `null` (sin comprobante o no aplica). Solo en el detalle: la lista no lo trae. Es un enum abierto: un valor nuevo se trata como desconocido. Solo expone el estado: ni la imagen del comprobante (`proof_url`), ni quién lo revisó, ni el motivo del rechazo | Esta entrega · `supabase/migrations/0031_business_dashboard_fields.sql` (`orders_payment_proof_status_chk`) |
| **`currentWait` en `GET /customer/orders/{id}`** | La app pinta la cuenta atrás del plazo que corre (validación, aceptación, pago o revisión del comprobante) sin escribir ningún minuto ni fiarse de la hora del aparato | Opcional y anulable: `{ kind, startedAt, deadlineAt, totalMinutes, remainingSeconds }` o `null` si ningún plazo corre (o cualquiera de las cuatro claves de plazo de `app_settings.timers` trae un valor que la base no lee como entero, y entonces `cancel_expired_prepay_orders` no cancela nada; o la API no pudo leer `app_settings.timers`: no se enseña un respaldo que quizá no sea el que aplica la base). Los minutos salen de `app_settings.timers` leídos como los lee `cancel_expired_prepay_orders` (0287), con sus mismos respaldos si la clave falta: aceptación 5, pago 15, validación 5, revisión 10; se enseña el plazo que el servidor va a hacer cumplir. `totalMinutes` puede ser 0 o negativo si así está configurado: el servidor lo aplica, el plazo vence desde su inicio y `remainingSeconds` es 0. `kind` es un enum abierto (`validation`, `acceptance`, `payment`, `proof_review`): uno nuevo se trata como desconocido. Los instantes van en UTC (API-8). `deadlineAt` es el instante desde el cual el servidor cancela el pedido si sigue en ese estado: nunca antes, con hasta cerca de un minuto de retraso. `remainingSeconds` es lo que quedaba al responder (0 si venció; `0` con el pedido todavía en su estado es normal): la app lo ancla con un reloj monótono y el sondeo lo refresca. Calca los cuatro bloques de `cancel_expired_prepay_orders` (0287), que es la única que ejecuta las cancelaciones por tiempo: tanto el pg_cron como el despertador de Inngest la llaman (decisión de Fable, 2026-12-20). El plazo se recalcula con la configuración vigente en cada respuesta y manda la última. Una app que no lo conoce lo ignora; `prepayTimers` de `/public/config` sigue siendo su respaldo, leído de la misma forma: con la clave ausente usa los respaldos de la cancelación automática (aceptación 5, pago 15), y es `null` si la cancelación automática no correría o si alguno no es un entero positivo (CAX-B-001) | Plan `2026-12-08-ux-pedido` T1 · CUS-TRK-005 |
| **Campos nuevos en `GET /customer/orders/{id}/prepay-info`** | La app sabe si puede subir captura sin deducirlo del estado del pedido | `totalText` con `currency` (`PEN`) (D-39; `total` sigue como número por compatibilidad y el código nuevo no lo usa), `proofOptional`, `canUploadProof`, `paymentProofStatus` (enum abierto) y `paymentVerifiedAt` (UTC). La app no deduce si puede subir captura de `status`: lee `canUploadProof`. En el pago único (`pending_yape` con entrega) la captura es opcional, se admite solo con el pedido aceptado por el negocio y mientras no haya ingreso confirmado, con dos intentos (el segundo, solo después de que el negocio rechace el primero: mientras la captura anterior está en revisión `canUploadProof` es `false` y subir responde 409 `invalid_state_transition`, con «Tu captura anterior todavía está en revisión» en `detail`; `0306`), y **no cambia el estado del pedido**. Si el negocio no puede confirmar ese pago ahora (`confirm_delivery_payment` apagada o revertida, o no se sabe), `paymentQr`, `yapeNumber` y `qrUrl` van en `null` y `canUploadProof` en `false`: la app no invita a pagar por adelantado. `proofOptional` va entonces en `false`, salvo con una captura en revisión o cuando no se pudo saber (CAX-A2-005). El prepago obligatorio no cambia. La subida usa las mismas dos rutas del prepago (`prepay-proof/upload-url` y `prepay-proof`) | Sucesor de #245 · `0302` |
| **`POST /business/orders` exige `Idempotency-Key`** | Que un reintento de la cajera tras un corte no cree dos pedidos | UUID; sin ella o con otro formato, 422 y no se crea nada. Misma clave y mismo cuerpo: el mismo 201 con `idempotency-replayed: true` y `data.replayed: true`. Misma clave y otro cuerpo, o de un pedido ya cancelado: 409 `conflict`. También 409 `conflict`, una sola vez por contenido y sin crear nada, si en las últimas 24 h el negocio tiene un pedido manual sin cancelar del mismo celular o nombre que creó la API anterior sin guardar su clave: el envío puede ser su reintento (CAX-B-006); el siguiente toque con los mismos datos y otra clave sí crea, y si la cajera corrige algo se le avisa otra vez. Todos los 409 de esta ruta son `conflict` y el panel enseña el `detail`; no es `idempotency_conflict` porque el panel de `66658c34`, al leer ese código, genera otra clave y reenvía solo (CAX-B-004). El panel avisa de que ya quedó registrado y no reenvía. Un rechazo no consume la clave. El panel ya la enviaba. La `0311` va antes que la API | `0311` |
| **`POST /business/orders/{id}/payment-confirmation`** | El negocio confirma que le entró el pago único | Solo el dueño del negocio del pedido; con o sin captura. Antes de que el negocio acepte el pedido responde conflicto (`order_not_accepted`). No cambia el estado del pedido ni escribe en el libro de cargos. Repetirla devuelve lo mismo, sin segundo evento. Los códigos salen por `hint` según `deliveryPaymentDomainError` | Sucesor de #245 · `0302` |
| **`POST /business/orders/{id}/payment-proof/reject`** | El negocio rechaza una captura del pago único | Cuerpo `attempt` y `reasonCode` (de `DELIVERY_PAYMENT_REJECT_REASONS`). No cancela el pedido, no pone falta y no deshace un ingreso confirmado. Un `attempt` distinto del vigente es conflicto | Sucesor de #245 · `0302` |
| **`GET /driver/orders/{id}/prepay-proof`** y los campos `hasPaymentProof`, `paymentProofStatus` y `paymentVerifiedAt` de `GET /driver/orders/{id}` | El motorizado mira la captura del pago único en la puerta | Solo el motorizado asignado y con el pedido no terminal; cualquier otro caso responde 404. URL firmada de 120 s. El motorizado nunca aprueba | Sucesor de #245 · `0302` |
| **`POST /driver/orders/{id}/transition` con `deliver`, sobre un pago único ya confirmado** | El motorizado no cobra otra vez lo que el negocio ya confirmó | Con el pago único confirmado por el negocio (`payment_intent` `pending_yape` y `paymentVerifiedAt` presente) solo se acepta `paymentReal` `paid_yape`, o ninguno (se registra `paid_yape`). Cualquier otro método (`paid_cash`, `paid_mixed`, `paid_prepaid`) responde 409 `invalid_state_transition` con el mensaje «El restaurante ya confirmó el pago por Yape o Plin: entrega sin cobrar» y no escribe nada. Sin confirmación del negocio no cambia nada | `0303` |
| **`POST /business/orders/{id}/transition` y `POST /driver/orders/{id}/transition` con un pedido ajeno** | Un actor no averigua si existe un pedido que no es suyo | Un pedido de otro negocio, uno que el motorizado no tiene asignado (o, en `take`, de un negocio donde no está autorizado) y uno que no existe responden igual: 404 `not_found` con «Este pedido no existe o ya no está a tu cargo» en `detail`, y no se escribe nada. Antes, lo ajeno respondía 409 `invalid_state_transition`. Ninguna app decide por esa diferencia: Android no llama a estas rutas y las webs no distinguen el 404 del 409 en una transición (la cola del motorizado descarta cualquier error y «deslizar para tomar» solo mira el 409 de un `take` legítimo). Es la regla de lo ajeno de las demás rutas: `POST /business/orders/{id}/validate`, `request-validation`, `extend-prep` y `notify-pickup`, `PATCH /business/orders/{id}`, `POST /business/fraud-claims` y `POST /customer/orders/{id}/cancel` también responden a un pedido ajeno el mismo 404 `not_found` que a uno inexistente, con «Pedido no existe» en `detail` | CAX-003 de Codex (lote A R1, 2026-12-20) · `0303` |
| **`cancel` del negocio y del admin: el motivo lo fija el rol** | Nadie evita la devolución de un pago confirmado eligiendo el motivo | `POST /business/orders/{id}/transition` con `cancel` admite solo `reason` `business_cancelled` (o ninguno), y la cancelación del admin solo `admin_cancelled`. Cualquier otro motivo responde 409 `invalid_state_transition` y no escribe nada. Las apps ya mandan siempre esos valores (Jesús, 2026-12-20) | `0306` |
| **Avisos del pago único** | Saber qué falta | Los eventos `OrderPaymentProofUploaded`, `OrderPaymentConfirmed` y `OrderPaymentProofRejected` aún no generan push | Sucesor de #245 · `0302` |

**Lo que aún falta en REST para la app nativa:** que el cliente vuelva a ver el comprobante que subió. Es menor: no
bloquea pedir ni pagar. La web del cliente (`apps/customer`) está congelada y no adopta estas ampliaciones.
