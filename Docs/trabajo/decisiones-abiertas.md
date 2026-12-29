# Decisiones abiertas

Cola única de decisiones pendientes (`Docs/README.md` §4). Jesús la revisa cada semana. Está exenta del borrado por inactividad de `Docs/trabajo/`. Cuando una entrada se decide, pasa al ADR o al canon que corresponda y se borra de aquí.

Formato de cada entrada: fecha · qué bloquea · quién la detectó · contexto · alternativas · recomendación. Los números no se reutilizan.

Cada entrada se contrastó el 2026-10-12 con `DECISIONS.md`, `Docs/decisiones/`, `Docs/planes/movil/decisiones.md` y `Docs/planes/movil/contrato-rest.md`. Lo que ya estaba decidido no entra y se cita su decisión; lo que ya estaba abierto en `Docs/planes/movil/decisiones.md` remite a su D-xx:

| Entrada | Por qué no está aquí |
|---|---|
| DA-01 · Camino del OTP | El OTP del teléfono ya va por la API (`customer/phone/send-code` y `customer/phone/verify`) y la sesión es del SDK de Supabase Auth (`contrato-rest.md` §1). Si el teléfono pasa a ser una identidad de acceso, es la D-22, abierta en `Docs/planes/movil/decisiones.md` §3 |
| DA-04 · Métodos de pago en la app nativa | La app usa el mismo contrato REST que la PWA (D-21, D-38) y las reglas de pago de `DECISIONS.md` (§7). Qué se ofrece lo calcula el servidor (`customer/payment-options`) |
| DA-05 · Qué se conserva al borrar una cuenta | Decidido: D-44 |
| DA-07 · Tope y ventana de las promociones | Abierta en la D-24 (`Docs/planes/movil/decisiones.md` §3: consentimiento, horas de silencio, frecuencia máxima). Valor inicial propuesto por el paquete: como mucho 2 promociones por usuario por semana, entre las 10:00 y las 21:00 (hora de Lima); se decide dentro de la D-24, antes de enviar la primera promoción |
| DA-09 · Versiones mínimas de sistema | Decidido: D-47 (Android 8 e iOS 17) |
| DA-13 · Fuente del criterio de DES-5 | Lo resuelve el PR de los estándares |

Los números DA-01 a DA-14 se conservan aunque falten entradas.

---

### DA-02 · Dominio de la API

- 2026-10-12 · Bloquea: antes de crear los proyectos nativos · Detectó: Claude
- **Contexto**: hoy la API se sirve en `apiv2.tindivo.com` (medido el 2026-08-28 en `Docs/negocio/apps.md`; las web viven en `tindivo.com` y sus subdominios). `apps/api` es el desplegable que expone `packages/backend`. Las apps instaladas llamarán a su dominio durante años.
- **Alternativas**: (a) un dominio estable y neutro para la API, por ejemplo `api.tindivo.com`, desde el que se pueda mover el servidor detrás de un proxy; (b) quedarse con `apiv2.tindivo.com`, cuyo nombre arrastra la versión.
- **Recomendación**: (a). Un nombre que no cambia permite mover las rutas a otro servidor sin publicar versiones nuevas de las apps.

### DA-03 · Enrutador de la API

- 2026-10-12 · No bloquea · Detectó: Claude
- **Contexto**: los handlers son Fetch API y declaran su método y su ruta (TS-17), así que el enrutador solo afecta a `apps/api`.
- **Alternativas**: (a) rutas por carpetas de Next.js con `toNextRoute`; (b) Hono, montado en Next.js o en un servidor propio, con el enrutador generado desde los handlers.
- **Recomendación**: (a) mientras la API siga en Next.js; (b) al salir de Next.js.

### DA-06 · Política de versiones soportadas

- 2026-10-12 · Bloquea: antes de publicar · Detectó: Claude
- **Contexto**: la D-41 ya fija que los mínimos son independientes para Negocios Android, Customer Android y Customer iOS; falta cuánto tiempo se soporta una versión publicada.
- **Recomendación**: soportar toda versión publicada en los últimos 90 días; subir la mínima con el tráfico por versión (CLI-3, CLI-15).

### DA-08 · Herramienta de *crashes* y errores de las apps

- 2026-10-12 · Bloquea: antes de crear los proyectos nativos · Detectó: Claude
- **Contexto**: el repo no tiene hoy ningún rastreador de errores (no aparece Sentry ni Crashlytics en el código ni en el canon).
- **Alternativas**: (a) Firebase Crashlytics, en el mismo proyecto de Firebase que el push; (b) Sentry, que también cubre web y API.
- **Recomendación**: (a) para las apps (sin coste según Firebase; verificar las condiciones vigentes). La API y las web siguen sin rastreador hasta que se decida.

### DA-10 · Identidad propia por agente en GitHub

- 2026-10-12 · No bloquea · Detectó: Claude
- **Contexto**: GitHub no deja que el autor apruebe su propio PR, pero si todos los agentes firman con la misma cuenta, GitHub ve un solo autor.
- **Alternativas**: (a) una identidad por agente y protección de rama que exija la aprobación de otra; (b) mantener la regla como instrucción.
- **Recomendación**: (a) cuando sea viable. Mientras tanto, «nadie revisa su propio trabajo» es instrucción, no mecanismo (`Docs/README.md` §7.1).

### DA-11 · Dominio para *deep links* y la página de borrado

- 2026-10-12 · Bloquea: antes de crear los proyectos nativos · Detectó: Claude
- **Contexto**: Universal Links y App Links exigen un dominio propio con HTTPS que sirva `apple-app-site-association` y `assetlinks.json`. Google exige además un enlace web para borrar la cuenta. El dominio de la marca ya es `tindivo.com`; falta decidir en qué subdominio se sirven esos archivos y la página de borrado.
- **Decidir**: el subdominio, y el de la API si DA-02 es (a).

### DA-12 · Identificadores de las apps

- 2026-10-12 · Bloquea: antes de crear los proyectos nativos · Irreversible · Detectó: Claude
- **Contexto**: el bundle ID de iOS y el `applicationId` de Android no se pueden cambiar después de publicar. **Android ya está decidido** (Jesús, 2026-10-22: `com.tindivo.customer`, con `.dev` en el sabor de staging; `Docs/arquitectura/estandares/kotlin.md`); queda el bundle ID de iOS.
- **Recomendación**: el dominio de la marca invertido + `.customer`: `com.tindivo.customer`, porque el dominio es `tindivo.com`.

### DA-14 · Procedimiento de incidentes (OPS-9)

- 2026-10-12 · Bloquea: antes de publicar · Detectó: Claude
- **Contexto**: falta `Docs/operacion/incidentes.md`. Lo técnico lo redacta Claude; los plazos y las notificaciones legales los fija Jesús.

### DA-15 · JWT local (JWKS) frente a `getUser()` en la API

- 2026-10-12 · No bloquea la construcción de rutas; bloquea la optimización de latencia · Detectó: Claude, a partir de `contrato-rest.md` (paso 4)
- **Contexto**: hoy `requireRole` llama a `auth.getUser(token)` (una ida a Supabase Auth) y después consulta `user_roles`, antes de la consulta que se quería (`Docs/negocio/apps.md`, medición de latencia). API-12 del paquete de estándares da por obligatoria la verificación de autenticación y el contrato dice que esta optimización se mide antes de decidirse: no está probado que `getUser` detecte al instante una sesión revocada (`contrato-rest.md` §5).
- **Medir antes**: TTL efectivo del token, renovación, cierre de sesión, revocación y bloqueo, con una configuración igual a la de producción.
- **Alternativas**: (a) verificar el JWT en local con las claves públicas (JWKS) y comprobar rol y propiedad dentro de la operación; (b) mantener `getUser()`; (c) mixto: local por defecto y `getUser()` en las acciones sensibles (por ejemplo, las de Negocios).
- **Recomendación**: no decidir hasta tener las mediciones. Con ellas, (c) si la revocación instantánea importa en las acciones sensibles.

### DA-16 · Mochila de 4: cómo sale a producción

- 2026-10-19 · Bloquea: las fases 1 y 2 de `Docs/planes/mochila-de-cuatro/plan.md` · Detectó: Claude
- **Contexto**: el motorizado tiene que poder llevar 4 pedidos y no 3; va como arreglo urgente desde `main`, sin migración. Jesús lo retoma cuando acabe el servicio en curso.
- **Decidir**: (1) si Vercel despliega `motorizados` a producción desde `main`; (2) traspaso por silencio: (a) `UPDATE` de `assignment_rules.maxOccupancySlotsPerDriver` en producción, revisado por Codex, o (b) esperar al lote 0248–0266; (3) si el tope cuenta espacios de mochila o pedidos.
- **Recomendación**: (2a), para que el traspaso por silencio no se quede en 3; y (3) espacios, que es lo que la app ya cuenta.

### DA-19 · Foto del motorizado en el seguimiento

- 2026-11-19 · Bloquea: el avatar de `seguimiento` (CUS-TRK-021) · Detectó: Claude
- **Contexto**: la maqueta dibuja un avatar con foto o iniciales; la foto es un dato personal de un tercero (Ley 29733, a verificar). Jesús aprobó el resto de decisiones del 2026-11-19 pero no esta.
- **Alternativas**: (a) solo iniciales; (b) foto si existe, está vigente y el motorizado dio su consentimiento; si no, iniciales.
- **Recomendación**: (b) con política de datos, o (a) si al lanzar no hay consentimiento registrado. Mientras tanto la app muestra iniciales.

### DA-20 · «No se presentó»: efecto de la falta y dinero prepagado

- 2026-11-19 · Bloquea: CUS-TRK-022 · Detectó: Claude · **Dinero** (invariante 9): requiere la revisión explícita de Jesús y de Codex.
- **Contexto**: `Docs/negocio/antifraude.md` dice que el motorizado espera 5 minutos y reporta, con falta al instante; la decisión del 2026-11-17 dice que el motorizado se va y la falta nace de noche, con confirmación de Jesús en el admin. Sin decidir: si la falta cuenta antes de confirmarse, qué pasa con el dinero de un pedido prepagado que termina en `no_show` y si el admin tiene hoy la pantalla de confirmar o anular. Todo ajuste de dinero se escribe solo en `business_charges`.
- **Alternativas**: (a) la falta nace «en revisión» y sin efecto hasta que Jesús la confirme; (b) cuenta al instante y se anula si Jesús lo decide.
- **Recomendación**: (a), y actualizar `antifraude.md` con la aprobación de Jesús. El destino del dinero prepagado, sin recomendación hasta tener la política.
- **Decidido en parte (Jesús, 2026-12-20, `0306`)**: con el pago ya confirmado (prepago verificado o pago único confirmado), el no-show con entrega no pone falta y no hay devolución automática. Sigue abierto lo demás: si la falta del cliente que no pagó nace «en revisión» o cuenta al instante.

### DA-25 · Espera del negocio: ¿el plazo completo o lo que queda?

- 2026-11-19 · Bloquea: CA-TRK-06 y la cuenta atrás de la espera (CUS-TRK-019, CUS-TRK-005) · Detectó: Claude
- **Contexto**: el criterio aprobado dice «Responde en hasta [plazo de aceptación] min», con el plazo completo; el requisito de la cuenta atrás dice que mientras corra un plazo se muestra lo que queda. Una sola línea no puede ser las dos cosas. La web muestra, aparte, la cuenta atrás en `m:ss` y sin texto propio. Android, desde el 2026-12-29, muestra «Quedan 6:40» y «de 8 min» al lado (rediseño delegado, pendiente del visto bueno de Jesús): no cierra esta decisión.
- **Alternativas**: (a) dos líneas: «Responde en hasta [plazo] min» fija y la cuenta atrás en `m:ss` (es lo que hacía Android hasta el 2026-12-29; Jesús decide si se le agrega un texto); (b) una línea que baja: «Responde en hasta [lo que queda] min»; (c) solo el plazo completo, sin cuenta atrás visible hasta el último tercio.
- **Recomendación**: (a). Conserva lo aprobado y da la cuenta atrás; la cuenta atrás va sin texto hasta que Jesús apruebe uno.
### DA-18 · Soporte de WhatsApp y responsabilidad por daños en Entregas

- 2026-11-19 · Bloquea: CUS-ENT-020 · Detectó: Claude
- **Contexto**: la decisión de Jesús del 2026-11-16 dice que los daños y pérdidas se atienden por el soporte de WhatsApp y que Tindivo responde por la conducta de sus motorizados; la redacción y el tope económico (S/ 200 en el borrador de 2026-09) esperan la revisión legal. Android no tiene ese texto.
- **Alternativas**: (a) esperar a la revisión legal; (b) publicar un aviso mínimo sin tope.
- **Recomendación**: (a). Jesús aprobó el 2026-11-19 dejarla abierta.
### DA-17 · Compartir plato y distintivo «Para compartir» (app cliente)

- 2026-11-19 · No bloquea el lanzamiento · Detectó: Claude (PR #198, capacidad `catalogo`)
- **Contexto**: el canvas dibuja un botón de compartir en la ficha del plato y un distintivo «Para compartir» en las filas de la carta. Sin enlaces compartidos (CUS-CAT-022 diferido) no hay destino, y nadie definió quién asigna el distintivo.
- **Decidir**: (1) a dónde lleva «compartir»; (2) si el distintivo lo marca el negocio o se calcula.
- **Alternativas**: (a) quitarlos hasta tener enlaces; (b) el negocio marca el distintivo en el panel; (c) calcularlo por reglas.
- **Recomendación**: (a). Jesús no respondió a esta decisión el 2026-11-19: queda abierta y no entra en la app.

### DA-21 · Apple con correo oculto en iOS

- 2026-11-19 · Bloquea: el inicio de iOS · Detectó: Claude
- **Contexto**: el correo oculto de Apple puede crear una segunda cuenta que choque con «un celular, una cuenta» (`D-63`). Sin verificar contra las tiendas. Es la única decisión del PR de Acceso y Cuenta que no traía una recomendación.
- **Alternativas**: se miran al empezar iOS.
- **Recomendación**: ninguna todavía.

### DA-27 · ¿El patrón Gateway entre ViewModel y DTO generados pasa a ser regla de `kotlin.md`?

- 2026-12-02 · No bloquea · Detectó: Claude (trinquete de imports de la app Android)
- **Contexto**: `kotlin.md` no dice si un `ViewModel` puede importar los DTO que genera OpenAPI (`com.tindivo.core.network.generated.model.*`). Medido el 2026-12-02: 11 de las 34 clases `ViewModel` de `:customer` los importan (`AccountViewModel.kt:10`, `AddressFormViewModel.kt:10-14`, `AddressListViewModel.kt:9`, `CatalogHomeViewModel.kt:8`, `CheckoutViewModel.kt:8-10`, `OrderDetailViewModel.kt:10`, `OrdersViewModel.kt:9`, `ReorderViewModel.kt:8`, `PhoneVerifyViewModel.kt:11-13`, `StoreDetailViewModel.kt:8`, `StoreListViewModel.kt:8`). El patrón en sentido contrario existe en cuatro interfaces, en las que el ViewModel habla con una interfaz propia: `courier/CourierGateway.kt:24`, `orders/PrepayGateway.kt:33`, `profile/ProfileGateway.kt:13` y `store/StoreGateway.kt:50`, enlazadas en `di/CourierModule.kt`, `PrepayModule.kt`, `ProfileModule.kt` y `StoreModule.kt`. Ni siquiera ahí es completo: `StoreDetailViewModel` y `StoreListViewModel` siguen importando `TrackStoreEventRequest.Type`.
- **Alternativas**: (a) regla OBLIGATORIA nueva en `kotlin.md`: el ViewModel no importa `generated.*`, lo envuelve un Gateway, con comprobación en la CI, y lo existente va a `excepciones.md`; (b) regla de GUÍA, sin bloqueo; (c) no hay regla: cada pantalla decide.
- **Recomendación**: (b) ahora y (a) cuando se migren las pantallas que se tocan de todos modos; así el Gateway aísla la UI de los cambios del contrato (CLI-1, CLI-2) sin abrir 11 excepciones de golpe. La decide Jesús.

### DA-31 · Endurecer `orders` en la tabla: estados terminales con un trigger

- 2026-12-20 · No bloquea · Detectó: Fable, al planear el cierre de CAX-001 (Codex, lote A R1) · Toca estado de pedidos y dinero: pasa por Codex y por la revisión de Jesús (invariante 9).
- **Contexto**: la `0307` quita a `anon` y `authenticated` la escritura directa de las tablas que solo escribe el servidor, así que con un JWT ya nadie saca un pedido de `delivered` ni reabre un `cancelled` por PostgREST. Pero `service_role` y las funciones `SECURITY DEFINER` siguen pudiendo hacerlo: la regla «`delivered` es terminal» (invariante 8) se sostiene porque ninguna de las funciones que escriben `orders.status` lo hace, no porque la tabla lo impida. Los fixtures de las pruebas rebobinan estados con `setOrderStatus` (`apps/api/lib/__tests__/helpers/local-db.ts`), y la guarda de idempotencia del `refund_charge` (`0306`) existe precisamente por ese rebobinado. Límite conocido que cerraría (revisión ajena, 2026-12-23): reabrir a mano un `cancelled` con una apelación aprobada y el reembolso pendiente, y volver a confirmarlo y cancelarlo, deja dos cargos de reembolso, el automático y el de `register_appeal_refund` (`Docs/negocio/dinero.md`).
- **Alternativas**: (a) un trigger `BEFORE UPDATE OF status` en `orders` que rechace salir de `delivered` y de `cancelled` para todos, `service_role` incluido, adaptando los fixtures; (b) dejarlo en las funciones, como hoy, con las pruebas de catálogo de la `0307`.
- **Recomendación**: (a) en una entrega propia, fuera de la Ronda 2 de la versión final: cambia la suite entera y el riesgo de romperla con dos rondas de Codex por delante es alto (plan de Fable, §1).
- **Riesgo residual de la `0307`** (revisión ajena, 2026-12-20): `authenticated` conserva INSERT, UPDATE y DELETE en las tablas que las webs escriben con su JWT, y en casi todas hay además una política `*_admin_all FOR ALL`. Con un JWT de admin, por PostgREST y sin pasar por la API, se puede: cambiar precios, extras y disponibilidad del menú de cualquier negocio (`mi_admin_all`, `mc_admin_all`, `mmg_admin_all`, `mmo_admin_all`, `mimg_admin_all`: los precios son dinero); cambiar horarios y días de servicio de cualquier negocio, incluido el sencillo declarado (`bs_admin_all`, `bsd_admin_all`); crear y editar el directorio de direcciones (`address_directory_insert` y `_update`); y borrar o insertar descartes de reseña (`order_review_dismissals_admin_all`, con INSERT). `customer_addresses` solo tiene la política del propio cliente. Cerrarlo es mover esas escrituras del admin a la API o acotar las `*_admin_all` a SELECT; va con esta decisión o en una propia.

### DA-32 · ¿Debe `register_appeal_refund` negarse o avisar cuando el pedido ya tiene un cargo de reembolso?

- 2026-12-21 · No bloquea · Detectó: Fable, al decidir el cierre de CAX-006 (Codex, lote A R2) · Toca dinero: pasa por Codex y por la revisión de Jesús (invariante 9).
- **Contexto**: desde la `0309` (en el candidato, pendiente de la revisión de Jesús), aprobar una cobertura de fraude sobre un pedido que ya tiene un `refund_charge` se niega. `register_appeal_refund` (`0124`) no cambia: toma el mismo candado (la fila del pedido, `FOR UPDATE`), pero no mira si ya hay otra devolución. No es un cargo automático: registra, con la captura obligatoria, un Yape o Plin que el admin **ya envió** al cliente, y sus precondiciones no se cruzan con la devolución automática de una cancelación (solo se apela un pedido cancelado por `proof_rejected_final` o `prepay_timeout`). Queda un orden sin guarda: una cobertura aprobada primero y el reembolso de una apelación del mismo pedido después dejan dos cargos. La cobertura de fraude no se usa en la operación (`Docs/negocio/dinero.md`).
- **Alternativas**: (a) dejarlo como está; (b) negarse igual que la cobertura (`refund_already_registered`); (c) registrarlo y avisar en el admin de que el pedido ya tenía otra devolución.
- **Recomendación**: (a). Registra un dinero que ya salió: negarlo escondería del libro una transferencia hecha. Decisión de Fable en `tindivo-auditorias/2026-12-20-version-final-r1/debate/decision-r3-base-fable.md` §2.2; la decide Jesús.
- **Decidida (Jesús, 2026-12-22): opción (d)**, que no estaba en la lista: la exclusividad se decide antes, al **aprobar** la apelación. Si el pedido ya tiene un cargo de reembolso no se aprueba, y así el admin no llega a enviar otro pago; el registro de lo ya enviado se mantiene. La implementa la `0310`, que además niega la cobertura con el reembolso de una apelación pendiente y corrige que ese reembolso no se pudiera registrar nunca (`resolve_appeal` deja el reporte en `resolved` y `register_appeal_refund` lo rechazaba por eso). Falta: la revisión de dinero de Jesús (invariante 9) y la firma de Codex.
- **Lo que esta opción deja sin salida**: si se aprobó una cobertura, aunque sea por parte del total, y la apelación del cliente es legítima, no se puede aprobar. La única otra salida es resolverla a favor del restaurante, que le pone una falta al cliente; si se deja pendiente, el cliente no puede volver a pedir ni borrar su cuenta (medido en local el 2026-12-22). No hay función ni pantalla para anular un cargo. La cobertura no se usa hoy, así que no hay casos.

### DA-33 · CLI-6 pide descartar la clave de idempotencia ante un 4xx y guardarla en disco: ¿vale para el pedido manual?

- 2026-12-22 · No bloquea · Detectó: la revisión ajena del pedido manual duplicado (`0311`).
- **Contexto**: CLI-6 (`Docs/arquitectura/estandares/README.md`) manda reutilizar la clave hasta un 2xx o un 4xx y guardarla en disco. El panel de negocios se aparta en un punto: si hay un envío sin confirmar, un 4xx del reintento **no** suelta la clave, y un 401 no la suelta nunca. Con un 401 por sesión vencida, soltarla volvía a duplicar el pedido.
- **Hechos nuevos** (2026-12-23, CAX-D-006): el panel ya guarda la clave en disco. Cada envío sin confirmar es una entrada propia de `localStorage`, con la cuenta y la clave en el nombre: sobrevive a cerrar la pestaña, otra cuenta no la consume y dos pestañas de la misma cuenta no chocan. No guarda los datos del pedido, solo una huella corta que reconoce el mismo pedido vuelto a escribir. No es un cifrado: quien conozca casi todo el pedido puede comprobar con ella una suposición sobre el resto; el celular queda fuera para que no se saque probando números. Si se escribe otro distinto con uno sin confirmar, el panel avisa y no envía hasta que la cajera vuelve a tocar. La clave que dejó en una pestaña la versión anterior del panel se sigue usando tras actualizar (2026-12-25, D-R2-1).
- **Hechos nuevos** (2026-12-27, CAX-D-006 y CAX-DE-003; corrigen lo que sigue donde no coincida): con algo sin confirmar, el mismo pedido vuelve a salir con su clave, sin consultar si solo hay uno que coincida y consta que es el mismo. Antes de enviar uno distinto, el panel pregunta al servidor por las claves pendientes (`GET /business/orders/attempts/{key}`), también por las ya avisadas. Si entró, lo dice. Si por una ya avisada no contesta y la pestaña recuerda que era del mismo cliente, avisa otra vez, una por datos. Si no consta, una corrección en el mismo formulario sale con la misma clave y queda un recordatorio de lo anterior. Ninguna clave se borra ya por la edad: el reloj del equipo puede saltar. En la misma pestaña, dos pedidos que solo difieren en el celular ya no comparten clave; tras recargar sí, porque el celular no se guarda.
- **Hechos nuevos** (2026-12-28, textos aprobados por Jesús; corrigen lo anterior y lo que sigue donde no coincida): si el servidor contesta que el envío anterior no consta y los datos cambiaron, el panel pregunta «Tu envío anterior no entró. ¿Es el mismo pedido corregido o es otro?» y no envía nada hasta que la cajera elige. «Es el mismo» sale con la misma clave y sin recordatorio: aunque el primero llegue tarde, queda uno solo. «Es otro» sale con una clave nueva, y el primero conserva la suya: si llega tarde quedan los dos. Si llegó mientras ella elegía, el panel dice que ya quedó registrado.
- **Cuándo se pregunta** (2026-12-28): solo por un envío del que consta que es de este cliente (en todo lo que viajó con su clave coinciden dos de tres: celular, nombre y referencia, sin mirar mayúsculas, tildes ni espacios de más) y que es el **único** que puede ser «tu envío anterior». En cualquier otro caso sale el aviso de siempre («Hay un envío anterior que no sabemos si entró…»), también en el mismo formulario: si aquel era de otro cliente o no se sabe de quién era (otra pestaña, o tras recargar); si hay dos o más que pueden ser de este cliente, o alguno del que no se sabe; si después se le rechazó otro a ese cliente; o si aún espera respuesta. Con los mismos datos ante los que ya se avisó no se repite nada. Si el servidor no contesta por él: en otro formulario se avisa; en el suyo, y si consta que es de este cliente, sale con su clave y queda un recordatorio (punto 4 de «Lo que queda»). Tras el aviso, otro pedido sale con una clave nueva, nunca con la de aquel envío. Motivo: la cajera contesta por el pedido que tiene en la cabeza, y con la clave de otro, ese otro se perdería sin que nadie lo dijera. Para avisar basta que coincida el celular.
- **Cuánto se repite el aviso** (2026-12-28): una vez por datos. Si puede ser de este cliente, mientras no conste; si no se sabe de quién es, durante 6 minutos desde la primera vez que el servidor dice que no consta, con el reloj de esa pestaña (si vuelve a salir o se recarga, empiezan otra vez). Pasado un día y esos 6 minutos ya no se consulta. No se guardan datos del cliente en el equipo.
- **Tras un rechazo** (2026-12-28): si dijo «Es el mismo» y el servidor lo rechazó, repetir los mismos datos sale sin preguntar; si los cambia, se vuelve a preguntar, porque puede ser otro pedido de ese cliente. Si la sesión venció antes de enviarlo, cuenta como un rechazo: por los demás envíos que pueden ser de ese cliente se avisa en vez de preguntar. Tras un 401 se corrige con la misma clave, que olvida lo rechazado, y antes se avisa de los demás envíos pendientes. Un rechazo que llega tarde no cambia nada si con esa clave ya salió otro envío después.
- **Alternativas**: (a) ajustar CLI-6: un 4xx solo suelta la clave si no hay un envío anterior sin confirmar, y un 401 nunca; (b) dejar CLI-6 como está y anotar el panel en `excepciones.md`. La (c), una clave en disco por pestaña, ya no hace falta.
- **Recomendación**: (a). Es un fallo de la regla, no del panel, y conviene revisar con ella las apps de Android e iOS.
- **Lo que queda** (lista exacta, 2026-12-28; corrige lo que diga lo anterior):
  1. **Doble sin aviso**, solo tras recargar (también en la misma pestaña) o en otra pestaña: (a) si ya se avisó una vez de aquel envío y llega pasados los 6 minutos; (b) si ya se avisó una vez y el servidor no contesta por él al enviar el siguiente; (c) en los primeros 20 segundos de aquel envío, mientras consta que espera respuesta, **aunque no se haya avisado nunca** de él.
  2. **Doble con aviso**: la cajera lee el aviso y toca de nuevo sin mirar Pedidos, o contesta «Es otro» y era el mismo.
  3. **Pedido perdido sin recordatorio**: contesta «Es el mismo» y era otro pedido de ese mismo cliente.
  4. **Pedido perdido con recordatorio**: en el mismo formulario escribe otro pedido del **mismo** cliente y el servidor no contesta por el anterior. Se supone que es una corrección y sale con su clave, porque lo contrario duplicaría cada corrección con mala señal. El panel lo recuerda **una sola vez**, antes del siguiente pedido, sin decir de cuál es. Pasa lo mismo si otra pestaña usó esa clave para un pedido que solo difiere en el celular.
  5. **Dos pedidos iguales**, o tras recargar dos que solo difieren en el celular, comparten clave: el segundo no se crea y el panel dice que ya estaba registrado.
  6. **Un pedido que no sale**: si hay dos envíos pendientes con esos mismos datos, o uno con esos datos y además el de ese formulario es del mismo cliente, y el servidor no contesta por ninguno, el panel no lo envía desde ahí, por mucho que se insista, hasta que conteste. En el segundo caso sí sale desde un formulario nuevo. Los demás pedidos sí salen.
  7. Los recordatorios y las claves se pierden si se borran los datos del navegador, o si no se pudieron guardar y se recarga.
  8. **Avisos de más**: con dos envíos pendientes del mismo cliente se avisa en vez de preguntar, igual que con otro que solo comparte el celular. Y al actualizar puede salir uno por la clave que dejó la versión anterior, que pudo no haberse enviado nunca. También sale uno al siguiente cliente si el mismo envío recibe dos 401 seguidos, aunque ninguno pudo entrar.
- **Sobre los 6 minutos**: no son una garantía. Suman los 15 s que espera el navegador y los 5 minutos que Vercel deja correr una función si nadie fija otra cosa (**supuesto**, no está en el repo). El servidor no mira cuándo salió un envío, solo que la sesión siga vigente: el límite seguro sería de unos 65 minutos si el token dura una hora (**supuesto**, tampoco está en el repo).
- **Medido** con el código del panel y un servidor simulado: (1) uso realista, 16.000 pedidos por caso, con recargas, dos pestañas, 401 y a veces el siguiente cliente escrito encima: con un 2, 5 y 15 % de envíos cortados, los dobles sin aviso pasan de 0, 2 y 2 a 0, 1 y 2 (todos llegaron pasados los 6 minutos); no se perdió ninguno, ni antes ni ahora; los avisos y preguntas por cada 100 pedidos, de 3,8, 8,3 y 23,9 a 3,2, 8,2 y 23,7. **El coste**: los dobles **con aviso** suben de 4, 14 y 44 a 7, 32 y 77, porque ahora se avisa en casos en los que antes se preguntaba. (2) 100 noches al azar de fallos seguidos, unos 13.000 pedidos, también con consultas sin respuesta o con la sesión vencida: ninguno perdido sin que el panel lo avise después, ningún doble sin aviso fuera de los casos del punto 1 y nadie atascado. Son **supuestos** los porcentajes, cuánto tardan los envíos y lo que hace la cajera: no hay una medida real de cortes.

### DA-34 · Al desplegar la `0311`, ¿cuándo se avisa de que un pedido manual puede ser el reintento de otro?

- 2026-12-25 · No bloquea · Detectó: Codex (CAX-B-006).
- **Contexto**: la API de `main` (`a0ef7091`) crea el pedido manual sin guardar su clave. Si se perdió la respuesta justo antes del despliegue, el reintento llega a la API nueva con una clave que la base no conoce y se crearía dos veces. No hay forma de saber con certeza si es el mismo pedido o dos iguales a propósito.
- **Lo que hace el candidato**: si en las últimas 24 h hay un pedido manual de ese negocio sin cancelar, del mismo celular **o del mismo nombre con el mismo total**, sin clave guardada, responde 409 y no crea nada. El aviso dice «¿Ya lo registraste? Mira en Pedidos o Historial: #ABCD2345 (S/ 30). Si es otro, toca de nuevo.» (texto aprobado por Jesús, 2026-12-26), nombra hasta **cinco** pedidos con su monto, los más parecidos primero, y solo cubre los que nombra: si hay más, el siguiente toque avisa de los que faltan. **El aviso es del envío que lo recibió y sirve para crear uno solo** (CAX-A-006, 2026-12-26): el panel nuevo dice en el siguiente toque qué aviso vio, y otra caja u otra pestaña con los mismos datos recibe el suyo. El panel antiguo no sabe decirlo: se le reconoce por su sesión, y su siguiente toque con los mismos datos, en 10 minutos, crea. Solo la API anterior deja pedidos sin clave, así que a las 24 h del despliegue ya no puede salir.
- **Alternativas**: (a) dejarlo así; (b) exigir además el mismo total: menos avisos de más, pero se duplica si la cajera corrigió el monto; (c) quitarlo y desplegar con los negocios cerrados y las pestañas del panel recargadas: sin código, pero depende de que se cumpla.
- **Recomendación**: (a), y desplegar igualmente fuera del horario de pedidos. **Riesgo que queda**: que la cajera toque otra vez sin mirar el tablero, que haya cambiado el celular **y además** el nombre o el monto en el mismo reintento (un solo cambio sí se reconoce: los dos paneles exigen el celular), o que el envío viejo llegue a la base después del nuevo. Y un caso solo del panel **antiguo**: dos pestañas sin recargar en el **mismo navegador** comparten sesión, así que si una recibe el aviso y en menos de 10 minutos la otra envía los mismos datos, la otra crea sin haberlo visto (y la primera, si insiste, recibe otro aviso). Con ese panel el servidor no puede distinguirlas. Por lo mismo, con el panel antiguo cualquier envío de esa sesión con los mismos datos y otra clave cuenta como «ya lo miré», también un doble toque sin leer. Y si el token no trajera `session_id` (los de Supabase Auth lo traen), todos los envíos así de la cuenta contarían como la misma sesión: no se queda nadie sin poder crear, pero una caja podría gastar el aviso de otra. Las tres cosas se cierran recargando las pestañas al desplegar (`Docs/operacion/deploy.md` §0.2). Dos cajas con sesiones distintas ya no tienen ese riesgo. **Molestia que queda**: si el negocio llama «Cliente» a todos, durante esas 24 h avisa solo la venta que coincide en monto con alguno de esos pedidos (o en celular). Con 30 pedidos «Cliente» de ayer: ningún aviso si ninguno tiene ese monto, **uno** si lo tienen entre uno y cinco, y uno más por cada cinco siguientes; solo llegaría a seis si los 30 costaran lo mismo que esa venta. Antes de afinar la regla (2026-12-26) eran seis en cada venta, y un aviso falso constante se deja de leer.

### DA-35 · ¿Se quita también del panel y del antifraude la llamada para validar el primer pedido?

- 2026-12-29 · No bloquea · Detectó: revisión del rediseño de Android.
- **Contexto**: Jesús dijo el 2026-12-29 que el cajero ya no validará llamando, y la app Android dejó de anunciar la llamada (CUS-CHK-027). El panel de negocios todavía pide «Llama al cliente y confirma el pedido antes de aceptar» y ofrece el motivo «Cliente no responde llamada»; los términos (`apps/customer/app/terminos/page.tsx` y `packages/legal/content/terminos.md`) dicen que el negocio puede llamar, y el canon (`AGENTS.md`, `Docs/glosario.md`, `Docs/negocio/plataforma.md`, `Docs/negocio/antifraude.md`) la cuenta como antifraude.
- **Alternativas**: (a) quitarla de todos lados; (b) quitar solo el aviso del panel y conservar el estado `validando`; (c) dejar el panel como está.
- **Recomendación**: (a), sin tocar el estado `validando`, que es del servidor.
