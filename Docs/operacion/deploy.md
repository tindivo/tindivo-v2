# DEPLOY.md — Runbook de go-live (Tindivo 2.0)

> Verificado: 2026-11-18 · erratas de `app_settings` contra `supabase/migrations` (0077, 0087, 0123, 0125); solo que las rutas y comandos existen; los pasos de go-live no se han vuelto a ejecutar
> desde el lanzamiento de agosto **(sin verificar)**. Antes de seguirlo, contrástalo con `Docs/planes/migraciones/`.

Checklist accionable para llevar el piloto a producción (San Jacinto · La Florencia · 1 moto).
Lo marcado **[tú]** requiere tus credenciales; el resto ya está preparado en el repo.

---

## 0. Pre-requisitos

- Proyecto Supabase **`tindivo-prod`** (`zpnipajgwfthxhdtzhly`). **No es "Web v2"**: aquel
  (`psjigdoinfpgrnedxeyf`) está ABANDONADO, y este documento lo nombraba como destino —aplicar
  migraciones ahí no rompe nada visible, que es justo lo peligroso: se cree hecho y no lo está.
  Ver `CLAUDE.md § Supabase`.
- Cuenta Vercel, cuenta Inngest Cloud (keys ya en `apps/api/.env.local`), dominio `tindivo.com`.

## 0.1 El orden: base de datos ANTES que apps

```bash
supabase db push      # aplica al remoto enlazado lo que falte
pnpm db:types         # tipos desde la base local migrada (no depende del push)
pnpm check:deploy     # tiene que salir en verde ANTES de desplegar las apps
```

**Este orden no es una preferencia, y equivocarlo no da un error visible.** El código de este
repo se escribe contra el esquema que va a haber —`database.types.ts` no se edita a mano: se genera
con `pnpm db:types` desde la base local, que debe estar en la última migración, para que el árbol
compile antes del push—, así que `pnpm type-check` compila igual
contra un prod que todavía no tiene las columnas. Cuando las apps salen primero:

- un `select` con una columna que no existe → PostgREST responde **400 por todo el select**, y el
  app lo descarta: el cliente ve «Añade tu primera dirección» aunque tenga tres guardadas;
- una RPC con un parámetro que no existe → **404**, y no se puede pedir.

Ninguno de los dos pinta un error. Por eso hay una puerta: `pnpm check:deploy` compara las
migraciones del repo con las aplicadas en el remoto, dice cuáles faltan y marca las que el código
YA asume. Si no puede consultar el remoto, **falla** — un permiso de despliegue dado a ciegas es
lo que viene a impedir.

### 0.2 La versión final (`0272`–`0317`): qué mirar antes y después

La ventana entera, paso a paso y con todas sus consultas: [`ventana-prod.md`](ventana-prod.md). Mientras dure, **manda esa
guía**. Aquí queda el detalle de la `0307`.

**Antes del push de la `0307`**, solo lectura. En una base en la `0271` tiene que devolver **siete** filas y solo esas: `UPDATE` de
`authenticated` en `customer_profiles`, columnas `full_name`, `phone`, `default_address`, `default_reference`, `default_coordinates_lat`,
`default_coordinates_lng` y `default_location_accuracy_m` (vienen de la `0004` y las quita la `0276`, antes de que llegue la `0307`). Con la
`0276` ya aplicada, ninguna. Con cualquier otra fila, la `0307` se niega y no cambia nada: decide cada una antes.

```sql
-- Tablas o vistas de otro dueño, y permisos de escritura por columna de anon o authenticated.
select 'otro dueño' as motivo, c.oid::regclass::text as cual, c.relowner::regrole::text as detalle
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and c.relowner <> 'postgres'::regrole
union all
select 'permiso por columna', format('%s.%I', c.oid::regclass, a.attname), x.grantee::regrole || ' ' || x.privilege_type
  from pg_attribute a
  join pg_class c on c.oid = a.attrelid
  cross join lateral aclexplode(a.attacl) x
 where c.relnamespace = 'public'::regnamespace and not a.attisdropped
   and x.grantee in ('anon'::regrole, 'authenticated'::regrole) and x.privilege_type in ('INSERT', 'UPDATE');
```

La `0307` también se niega si los privilegios por defecto de `postgres` seguirían abriendo las tablas nuevas a los clientes: ella solo
quita los de `anon` y `authenticated` en `public`. Solo lectura; tiene que salir **vacía**:

```sql
-- Privilegios por defecto de escritura que la 0307 no quita: globales, o de `public` para PUBLIC.
select donde, para, permisos,
       format('alter default privileges for role postgres%s revoke %s on tables from %s;', esquema, permisos, para) as quitar,
       format('alter default privileges for role postgres%s grant %s on tables to %s%s;', esquema, permisos, para,
              case when puede_darlos then ' with grant option' else '' end) as reponer
  from (select case when d.defaclnamespace = 0 then 'global' else 'en public' end as donde,
               case when d.defaclnamespace = 0 then '' else ' in schema public' end as esquema,
               case when x.grantee = 0 then 'public' else x.grantee::regrole::text end as para,
               x.is_grantable as puede_darlos,
               lower(string_agg(x.privilege_type, ', ' order by x.privilege_type)) as permisos
          from pg_default_acl d
          cross join lateral aclexplode(d.defaclacl) x
         where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'r'
           and x.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
           and ((d.defaclnamespace = 0 and x.grantee in (0, 'anon'::regrole, 'authenticated'::regrole))
             or (d.defaclnamespace = 'public'::regnamespace and x.grantee = 0))
         group by 1, 2, 3, 4) t;
```

**Si sale algo**, la `0307` no entra (`0307: los privilegios por defecto de postgres…`) y no cambia nada. Cada fila dice quién tiene el
permiso y trae el SQL exacto para quitarlo y para reponerlo. Quitarlo no cambia ninguna tabla que ya exista: solo cómo nacen las
siguientes. Va por migración, **nunca por el SQL editor**:

1. **Guarda la salida completa** fuera del repo. Es lo que había.
2. **Mira si alguno es legítimo.** Uno global vale en todos los esquemas. Esta consulta, de solo lectura, dice en cuáles, aparte de
   `public`, hay tablas de `postgres` donde los clientes ya escriben:

   ```sql
   select c.relnamespace::regnamespace as esquema, r.rol, count(*) as tablas
     from pg_class c cross join unnest(array['anon', 'authenticated']) as r(rol)
    where c.relowner = 'postgres'::regrole and c.relkind in ('r', 'p') and c.relnamespace <> 'public'::regnamespace
      and has_table_privilege(r.rol, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
    group by 1, 2;
   ```

   - **Vacía:** sobran todos. Sigue con el 3.
   - **Sale un esquema:** decide Jesús si sus tablas nuevas tienen que seguir naciendo abiertas. Si es que sí, el global se quita igual,
     porque la `0307` no lo admite, y en la misma migración, antes, se da solo en ese esquema:

     ```sql
     alter default privileges for role postgres in schema <esquema> grant <permisos> on tables to <para>;
     ```

   - **En `public` ninguno es legítimo:** la tabla que lo necesite recibe su `grant` en la migración que la crea.
3. **Escribe `supabase/migrations/0288_default_privileges_stop_opening_tables.sql`** con la columna `quitar` de cada fila, y
   `supabase/rollbacks/0288_default_privileges_stop_opening_tables.rollback.sql` con la columna `reponer`. El número tiene que ser menor
   que `0307`; con uno mayor, la `0307` va antes y vuelve a fallar. `0288` y `0289` están libres: compruébalo con
   `git log --all --oneline -- 'supabase/migrations/0288_*'`, que no debe dar nada. Es un cambio de permisos: lo firma Codex.
4. **Aplícala**, según dónde esté la base. Con la `0288`, la versión final son **39** archivos y no 38: corrige esa cuenta en
   [`ventana-prod.md`](ventana-prod.md) en el mismo commit, también en la comprobación de después del push.
   - **En la `0271`** (lo viste antes de la ventana): entra con las demás, en orden, sin `--include-all`. El `--dry-run` lista las 39.
   - **En la `0306`** (la `0307` ya se negó): la CLI pide `--include-all`, porque `0288` es menor que lo aplicado.
     `supabase db push --linked --dry-run --include-all` tiene que listar 12: la `0288` y de la `0307` a la `0317`.
   - **En la `0307` o después** (otra base que no tenía el problema, como puede ser stage): también pide `--include-all`, y hasta
     que entre la `0288` la CLI se niega a cualquier otro push. Tiene que listar la `0288` y las posteriores a la última
     aplicada; si ya está en la `0317`, solo la `0288`.

   **`--include-all` se usa solo en esos dos casos, y lo autoriza Jesús cada vez.** Mete todo lo que falte, también lo que no
   esperabas: lee los **nombres** de la lista uno por uno, no solo cuántos son. Si sobra o falta alguno, para.
5. **Comprueba** que la consulta de privilegios por defecto sale vacía.

**Para reponerlo**, copia el rollback de la `0288` a una migración nueva, con el número siguiente al último. Las tablas nuevas de
`public` vuelven a nacer abiertas a los clientes. Si después hay que revertir la versión final, `armar` pide mirar la `0288`: no toca nada
de lo que repone, así que se repite con `--revisada 0288`.

Una tabla de otro dueño solo la frena si `anon` o `authenticated` pueden escribir en ella. También la frena un permiso de
escritura dado a `PUBLIC`, que esta consulta no busca: si pasa, la `0307` falla sin cambiar nada y dice en qué tabla.

**Después del push**, solo lectura. Tiene que salir vacía: lo que salga se creó mientras corría la `0307` y quedó abierto o sin
preimagen. No reviertas por eso: ciérralo con una migración nueva.

```sql
select c.oid::regclass as cual, c.relowner::regrole as duenio,
       has_any_column_privilege('anon', c.oid, 'INSERT, UPDATE') or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE') as anon_escribe,
       has_any_column_privilege('authenticated', c.oid, 'INSERT, UPDATE') or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE') as authenticated_escribe
  from pg_class c
 where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and not exists (select 1 from public.migration_preimages p
                    where p.migration = '0307' and p.item = format('relacl:public.%I', c.relname));
```

**El mismo día, al publicar el panel de negocios** (después de que cada motorizado recargó su app): llama a cada negocio y que **recargue todas las pestañas del panel**, en
todas sus computadoras y tablets. Una pestaña sin recargar crea pedidos igual, pero ahí un aviso de «¿ya lo
registraste?» puede valer para otra pestaña del mismo navegador (DA-34).

## 1. Variables de entorno por app **[tú]**

Copia `.env.example` → `.env.local` (o configúralas en Vercel) por proyecto. Valores reales:

| Variable | customer | negocios | motorizados | admin | api |
|---|:--:|:--:|:--:|:--:|:--:|
| `NEXT_PUBLIC_SUPABASE_URL` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | ✓ | ✓ | ✓ | ✓ | ✓ |
| `NEXT_PUBLIC_API_URL` (= `https://apiv2.tindivo.com/api/v1`) | ✓ | ✓ | ✓ | ✓ | — |
| `NEXT_PUBLIC_APP_URL` (= `https://www.tindivo.com`) | ✓ | — | — | — | — |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | ✓ | ✓ | ✓ | ✓ | — |
| `NEXT_PUBLIC_SUPPORT_WHATSAPP` (= número real) | ✓ | — | — | — | — |
| `NEXT_PUBLIC_CARTO_API_KEY` (mapa CARTO; obligatoria en prod, en dev sin ella se usa OSM) | ✓ | — | ✓ | — | — |
| `SUPABASE_SERVICE_ROLE_KEY` (**secreto**) | — | — | — | — | ✓ |
| `INNGEST_SIGNING_KEY` / `INNGEST_EVENT_KEY` (**secreto**) | — | — | — | — | ✓ |

> El service_role y las keys de Inngest **solo** van en `apps/api`. Nunca en las apps frontend.

### 1.1 Variables del límite de OTP por número (SEC-03) y la puerta del build

Si el entorno **puede mandar SMS reales** (las tres `TWILIO_*` presentes, sea production, preview o
development), `apps/api` exige además **`OTP_PHONE_HMAC_SECRET`**, **`UPSTASH_REDIS_REST_URL`** y
**`UPSTASH_REDIS_REST_TOKEN`**:

- **En el build:** `pnpm build` de `apps/api` corre antes `scripts/check-sms-config.mjs` y **falla** (exit 1)
  nombrando las que faltan, sin imprimir valores. Sin Twilio (dev, CI) no exige nada.
- **El build carga el entorno como Next** (`loadEnvConfig` de `@next/env`, que viene con `next`): un Twilio puesto
  en `.env.local` o `.env.production` también activa la puerta. Lo ya exportado en la shell o inyectado por Vercel
  manda sobre los archivos, igual que en Next. La normalización es una sola (`envValue` en `lib/otp/sms-guard.mjs`):
  se recorta y vacío o solo espacios cuenta como ausente, tanto en la puerta como en ejecución (un token `' tok '`
  se usa como `'tok'`; no pasa la puerta para fallar luego contra Redis). En `apps/api/lib/env.ts`, la URL y el
  token de Upstash y el secreto del HMAC en blanco también cuentan como ausentes.
- **En ejecución:** si aun así se llega a desplegar así, `POST /customer/phone/send-code` responde **503**, no
  envía SMS y manda una alerta push a los admins (una por tipo cada 30 min). Requiere desplegar la Edge Function
  `send-push` (`supabase functions deploy send-push`), que entiende el evento `OpsAlert`.
- **Alerta operativa (`OpsAlert`): emisor autenticado.** `send-push` solo atiende `OpsAlert` si la petición trae la
  cabecera `x-ops-alert-secret` con el valor de **`OPS_ALERT_SECRET`** (comparación en tiempo constante; sin
  secreto configurado en la función, rechaza todo con 403) y reserva su turno en la base con `claim_ops_alert`
  (migración `0263`: una alerta por tipo cada 30 min, atómico). Hay que poner **el mismo valor** en dos sitios
  (32+ bytes aleatorios; no se reutiliza `OTP_PHONE_HMAC_SECRET`):
  - Vercel, proyecto `tindivo-api`: `OPS_ALERT_SECRET` (solo en ejecución; no hace falta en el build).
  - Edge Function: `supabase secrets set --project-ref zpnipajgwfthxhdtzhly OPS_ALERT_SECRET="<valor>"`.

  Orden: `db push` (0263) → `secrets set` → `functions deploy send-push` → desplegar la API. Sin el secreto en la
  API, `alertOps` lo deja en el log y no manda nada; la alerta es un aviso, no sustituye a la puerta ni al 503.
- **Límite público por IP: hoy está INACTIVO en producción.** Upstash no está configurado en `tindivo-prod`
  (cola del plan, MV4 y SEC-03b), así que ese límite no corre. `RATE_LIMIT_PUBLIC_ENABLED=true` lo enciende y está
  **apagado por defecto**: poner Upstash NO lo activa. Si algún día se configura Upstash y se quiere el límite
  público, hay que poner **también** `RATE_LIMIT_PUBLIC_ENABLED=true`. El límite por número de OTP no depende de
  este flag.
- **Build Command en Vercel (confirmar en el panel, [tú]).** Los `vercel.json` del repo no sobrescriben el
  comando de build (solo deciden qué ramas se construyen); la puerta vive en el script `build` de `apps/api/package.json` (`node
  scripts/check-sms-config.mjs && next build`). En el proyecto `tindivo-api`, Settings > Build & Development >
  **Build Command** debe estar **sin sobrescribir** (o ser `pnpm build` / `turbo build`), **no** `next build` a
  secas: con eso la puerta no corre.
- `turbo.json` pasa estas variables al build (`globalPassThroughEnv`) y además las lista en `tasks.build.env`, que
  entra en el hash: sin eso, un build cacheado de una corrida sin Twilio se reutilizaría y la puerta no correría.
  Si añades otra que el build deba ver, hay que listarla en ambos sitios.
- Despliegue de `send-push`: antes que la API (orden arriba). Mientras no esté desplegada con la rama nueva,
  la alerta no llega.
- Vercel: los valores **Secret** (antes «Sensitive») son de solo escritura en el panel pero se inyectan en el
  build y en las funciones; la propia doc habla de redactarlos «During builds» si salen en los logs
  (<https://vercel.com/docs/environment-variables/sensitive-environment-variables>). Hay que asignarlas al
  entorno correcto (Production / Preview) y **redesplegar** tras cambiarlas.

> `NEXT_PUBLIC_APP_URL` es lo que `customer` usa como `metadataBase`: de ahí salen las URLs
> canónicas, las de Open Graph y las del `sitemap.xml`. Si apunta a otro dominio, el enlace
> compartido y lo que indexe Google apuntan ahí. Sin la variable cae en `https://www.tindivo.com`,
> que es el valor correcto en producción — el riesgo es dejarla puesta a un preview de Vercel.
>
> Va con `www` porque el apex `tindivo.com` responde **307 hacia `www.tindivo.com`**: ese es el
> dominio canónico real, aunque la tabla de proyectos de abajo diga "apex". Si algún día el
> redirect se invierte, esta variable y el defecto de `apps/customer/lib/seo.ts` cambian juntos.

## 2. Edge Function secrets (Web Push) **[tú]**

El Edge Function `send-push` ya está desplegado. Para que **envíe** (no solo registre), setea sus secrets:

```bash
supabase secrets set --project-ref zpnipajgwfthxhdtzhly \
  VAPID_PUBLIC_KEY="<NEXT_PUBLIC_VAPID_PUBLIC_KEY>" \
  VAPID_PRIVATE_KEY="<privada de apps/api/.env.local>" \
  VAPID_SUBJECT="mailto:soporte@tindivo.com"
```

`SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` los inyecta Supabase automáticamente al Edge Function.

> **Rota** la llave privada VAPID y la signing key de Inngest si se compartieron en texto plano.

### Secretos del push nativo (MV7b; opcionales hasta que existan las apps)

`send-push` manda además a los dispositivos nativos (Android por FCM HTTP v1, iOS por APNs). Cada plataforma se
configura por separado y, sin su secreto (o con uno inválido), **solo esa plataforma queda apagada**: el Web Push y la
otra plataforma siguen, y la función deja una línea `native_push_disabled` con la plataforma en sus logs. No hace falta
tocar nada mientras no haya apps publicadas. Nunca se escribe un valor en el repo ni en un chat; se ponen así
(los valores salen de la consola de Firebase y de la cuenta de desarrollador de Apple, con respaldo fuera del repo, OPS-3):

```bash
# Android: la cuenta de servicio de Firebase con permiso de FCM (JSON completo en una sola variable)
supabase secrets set --project-ref zpnipajgwfthxhdtzhly FCM_SERVICE_ACCOUNT_JSON="$(cat <ruta-fuera-del-repo>/cuenta-de-servicio.json)"

# iOS: la clave .p8 de APNs, su Key ID, el Team ID y el mapa app -> bundle id
supabase secrets set --project-ref zpnipajgwfthxhdtzhly   APNS_KEY_P8="$(cat <ruta-fuera-del-repo>/AuthKey_XXXXXXXXXX.p8)"   APNS_KEY_ID="<10 caracteres>"   APNS_TEAM_ID="<10 caracteres>"   APNS_TOPICS_JSON='{"customer":"<bundle id>","negocios":"<bundle id>","motorizados":"<bundle id>"}'
```

`APNS_TOPICS_JSON` solo admite las apps `customer`, `negocios` y `motorizados`; una app sin entrada no recibe por APNs.
Tras cambiar un secreto hay que volver a desplegar la función (`supabase functions deploy send-push`).
Comprobación (sin enviar nada): en los logs de la función no debe aparecer `native_push_disabled` para la plataforma
que acabas de configurar. La migración 0270 añade la bitácora por canal y la purga diaria de tokens
(`app_settings.push_devices_retention`, plazos: decisión de Jesús, 2026-10-20); va antes que la función (`db push` primero).

## 2.2 send-push reclama el evento en la base **[tú]**

Hasta la migración 0264, `send-push` aceptaba a cualquiera con la clave anónima (pública en los bundles web):
un `POST /functions/v1/send-push` con un `event_type` real y el UUID de un pedido mandaba pushes falsos. Ahora
el trigger `dispatch_event` manda además el `event_id` del evento y la función lo **reclama en la base**
(`claim_push_event`, solo `service_role`): un solo uso por evento, solo si tiene menos de 15 minutos y solo si es
posterior al **corte** `app_settings.push_claim_since`. Lo que notifica sale de la base, no del cuerpo. Sin
`event_id` UUID responde **400**; con uno inexistente, viejo, anterior al corte o ya reclamado, **409**; en ambos
casos sin enviar nada. `OpsAlert` queda aparte: tiene su propio secreto (`x-ops-alert-secret`,
`OPS_ALERT_SECRET`).

No hay secreto compartido entre el trigger y la función a propósito: `pg_net` guarda las cabeceras en claro en
`net.http_request_queue` y el esquema `net` es de `supabase_admin` (legible por PUBLIC); ninguna migración puede cerrarlo.

**Por qué existe el corte.** La función vieja notifica sin escribir `push_claimed_at`. Sin corte, tras desplegar la
nueva, quien conociera el `event_id` de un evento ya enviado por la vieja podría reclamarlo (< 15 min) y provocar un
segundo envío. El corte deja **no reclamable todo evento anterior a él**, que es justo lo que la vieja ya envió.
Falla cerrado: sin fila, valor nulo o valor que no sea una fecha ISO válida, la función no reclama nada. La
migración **no** inserta la fila: la fija el operador (el PATCH de ajustes de la API no la expone).

**Orden seguro (no lo cambies).** Fuera de 18:00-23:00 (hora de Lima):

1. `supabase db push` (aplica la 0264: columna y función nuevas; el cuerpo conserva los campos viejos, así que la
   función hoy desplegada sigue funcionando).
2. `supabase secrets set --project-ref zpnipajgwfthxhdtzhly OPS_ALERT_SECRET="<valor>"` (el mismo que usa la API),
   si falta.
3. `supabase functions deploy send-push`.
4. **Espera 1 minuto**, para que drenen las instancias viejas de la función.
5. Fija el corte (SQL de escritura contra `tindivo-prod`, ejecutado por ti):

   ```sql
   insert into public.app_settings (key, value)
   values ('push_claim_since', to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))
   on conflict (key) do update set value = excluded.value, updated_at = now();
   ```

6. Comprueba (solo lectura): `select key, value, updated_at from public.app_settings where key = 'push_claim_since';`
   debe mostrar la hora de hace un momento.
7. Despliega la API.
8. Smoke: un `POST` con solo la clave anónima y un `event_id` inventado debe dar **409**; sin `event_id`, **400**;
   un pedido de prueba real debe seguir notificando.

**Entre el deploy y el corte** la función nueva responde **409 a todo `POST` con `event_id`** (no hay corte, así que
no reclama nada): los avisos de esos instantes se pierden. El dueño lo aceptó; por eso el paso 5 va justo después
del minuto de espera. No les pasa a los `POST` sin `event_id` (siguen en 400) ni a `OpsAlert` (tiene su propio
secreto y no pasa por el reclamo).

**Rollback.** El orden importa: el corte se invalida **antes** de redesplegar la función anterior. Mientras la
vieja está viva envía sin escribir `push_claimed_at`; si el corte antiguo siguiera ahí, al volver a la nueva esos
eventos serían posteriores a él y reclamables otra vez (segundo envío, CAX-001).

1. Invalida el corte (SQL de escritura contra `tindivo-prod`, ejecutado por ti):

   ```sql
   delete from public.app_settings where key = 'push_claim_since';
   ```

   Comprueba (solo lectura): `select count(*) from public.app_settings where key = 'push_claim_since';` debe dar **0**.
   Desde ese instante la función nueva, si aún estuviera viva, responde 409 a todo `POST` con `event_id`
   (fallo cerrado).
2. Redespliega la función anterior: `supabase functions deploy send-push` desde el commit previo a la 0264 (el
   cuerpo conserva `event_type`, `aggregate_id` y `payload`, así que sigue funcionando).
   Comprueba (solo lectura): `supabase functions list --project-ref zpnipajgwfthxhdtzhly` muestra `send-push` con
   la hora de este deploy, y el siguiente aviso real llega con normalidad. No crees pedidos de prueba en producción.
3. Solo si también vuelve la base: `supabase/rollbacks/0264_send_push_reclama_el_evento_en_la_base.rollback.sql`
   (borra además la fila del corte, por si se hubiera vuelto a fijar). Comprueba (solo lectura):
   `select count(*) from pg_proc where proname = 'claim_push_event';` debe dar **0**.

**Volver a la función nueva** es idéntico al primer despliegue: `supabase functions deploy send-push` → **esperar
1 minuto** → fijar el corte a `now()` (paso 5 del orden seguro) → comprobar el paso 6. La fila del corte tiene
que estar ausente al hacer el deploy; si no lo estuviera (se redesplegó sin invalidarla), bórrala **antes** de
seguir:

```sql
delete from public.app_settings where key = 'push_claim_since';
```

con su comprobación (`select count(*) … where key = 'push_claim_since'` = 0).

**Regla fija:** si alguna vez se redespliega la función nueva con una fila de corte vieja presente, primero se
borra la fila.


### 2.2.1 Reintento del aviso entero (migración 0272) **[tú]**

Hasta la 0271 un aviso se perdía sin que nadie se enterara si la llamada del trigger fallaba o si `send-push`
caía tras reclamar el evento. La 0272 da al reclamo un plazo (`push_retry.leaseSeconds`, 180 s) y añade el cron
`retry-push-dispatch` (cada minuto), que vuelve a llamar a `send-push` por los avisos que no terminaron: hasta
`maxAttempts` (3) reintentos, con espera de 1, 2 y 4 minutos, y nunca pasados `ttlMinutes` (15). Lo que agota
intentos o plazo queda con `push_dead_at` y el cron escribe **un** `PushDeliveryFailed` por corrida, que `send-push`
manda a los admins (con freno de 30 minutos). `send-push` marca el final con `complete_push_event`.

Nace **apagado**: sin `push_retry.since` el cron no hace nada. Orden (no lo cambies; fuera de 18:00-23:00 de Lima):

1. `supabase db push` (la 0272 es aditiva; la función desplegada sigue funcionando, pero aún no marca el final).
2. `supabase functions deploy send-push` (la que llama a `complete_push_event`).
3. **Espera al menos 1 minuto** desde el deploy, para que drenen las instancias viejas, y enciende con la hora de **ese
   momento**, no la del deploy (SQL de escritura contra `tindivo-prod`, ejecutado por ti):

   ```sql
   update public.app_settings
      set value = jsonb_set(value, '{since}', to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))),
          updated_at = now()
    where key = 'push_retry';
   ```

   Si encendieras antes del deploy, la función vieja reclamaría sin marcar el final y el cron repetiría avisos ya
   entregados.

**Cómo comprobar que está encendido** (solo lectura; `select public.retry_push_dispatch()` **no** se ejecuta a mano en
producción: escribiría): mira las últimas corridas del job (`select status, return_message, start_time from
cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'retry-push-dispatch') order by
start_time desc limit 5;`) y el estado de los avisos (`select count(*) filter (where push_done_at is not null) as
terminados, count(*) filter (where push_attempts > 0) as reintentados, count(*) filter (where push_dead_at is not
null) as perdidos from public.domain_events where occurred_at >= now() - interval '1 day';`).

**Cómo apagarlo:** quita la clave `since` (el cron vuelve a no hacer nada, el reclamo conserva su plazo):

```sql
update public.app_settings set value = value - 'since', updated_at = now() where key = 'push_retry';
```

**Rollback:** `supabase/rollbacks/0272_un_aviso_que_no_salio_se_reintenta.rollback.sql` (apaga el cron, restaura el
reclamo definitivo de la 0264 y conserva las columnas para auditar). Antes, apaga con el SQL de arriba.

## 2.1 Supabase Auth — onboarding del cliente **[tú]**

El onboarding del customer (bottom-sheet con Google; desde la 0279 el correo solo sirve para entrar a cuentas que ya existen) requiere
configuración manual en dashboards:

1. **Google Cloud Console** (console.cloud.google.com → APIs & Services → Credentials):
   - Crear **OAuth 2.0 Client ID** tipo "Web application".
   - Authorized JavaScript origins: `http://localhost:3000` y `https://tindivo.com`.
   - Authorized redirect URI: `https://zpnipajgwfthxhdtzhly.supabase.co/auth/v1/callback`.
2. **Supabase dashboard** (proyecto `tindivo-prod`):
   - Authentication → Sign In / Providers → **Google: ON** (pegar Client ID + Secret del paso 1).
   - Authentication → Sign In / Providers → Email: **desactivar "Confirm email"**
     (el flujo es "sin verificación de correo; empiezas a pedir al instante").
   - Authentication → URL Configuration → Redirect URLs: añadir
     `http://localhost:3000/auth/callback` y `https://tindivo.com/auth/callback`.
3. **Cuentas nuevas solo con Google (migración 0279)**. Con «Confirm email» apagado, el alta por correo
   permite preapropiar la cuenta de otra persona; el hook la cierra sin tocar la contraseña del personal.
   - **Primero** `supabase db push` con la 0279 (crea `auth_hooks.before_user_created`) y la web del cliente nueva publicada: la
     anterior todavía da de alta por correo. **Después**:
     Authentication → Hooks → «Before User Created» → Postgres → esquema `auth_hooks`, función
     `before_user_created` → activar.
     Al revés, GoTrue no encuentra la función y falla TODA alta, también la de Google.
   - Comprobar: un `signUp` con correo desde la clave anónima responde 403 «Las cuentas nuevas de Tindivo se
     crean con Google.»; entrar con Google con una cuenta nueva sigue funcionando; crear un negocio o un
     motorizado desde Admin sigue funcionando (`auth.admin.createUser` no pasa por el hook).
   - Marcha atrás: apagar el hook en el panel. La función puede quedarse.
   - `supabase/config.toml` lo activa solo en local; el panel de prod no lo lee.
4. **Sesiones y avisos (migraciones 0312 y 0315)**. Los avisos de cada aparato viven lo que vive su sesión. Un registro de antes de
   la 0312, que no dice de cuál es, se va cuando a la cuenta no le queda ninguna (0315).
   - **Antes** de aplicar la 0312, y siempre después: Authentication → Sessions con «Time-box user sessions» e «Inactivity
     timeout» apagadas (en `0`) y «Single session per user» apagada. Si alguna está puesta, no se aplica la 0312: cada sesión que
     el servidor cierre solo deja un aparato sin avisos. El resto de comprobaciones, en
     `Docs/operacion/revertir-la-version-final.md` («Antes del push de la `0312`»).
   - **Si soporte le cambia la clave a un negocio o a un motorizado, se lo avisa en el momento**: se cierran sus sesiones y no le
     llega ningún aviso, tampoco el de un pedido nuevo, hasta que vuelva a entrar. Que entre mientras dura la llamada.

> El mapa de direcciones usa **Leaflet + OpenStreetMap**: no requiere API key ni billing.

## 3. Vercel — 5 proyectos **[tú]**

Un proyecto por app, todos con root del monorepo y build filtrado:

| Proyecto | Root / build command | Dominio |
|---|---|---|
| tindivo-api | `pnpm --filter @tindivo/api build` | `apiv2.tindivo.com` (**no** `api.`) |
| tindivo-customer | `pnpm --filter @tindivo/customer build` | `tindivo.com` (apex) |
| tindivo-negocios | `pnpm --filter @tindivo/negocios build` | `negocios.tindivo.com` |
| tindivo-motorizados | `pnpm --filter @tindivo/motorizados build` | `motorizados.tindivo.com` |
| tindivo-admin | `pnpm --filter @tindivo/admin build` | `admin.tindivo.com` |

- Install command: `pnpm install --frozen-lockfile`. Output: `apps/<app>/.next`.
- La whitelist CORS (`apps/api/lib/http/cors.ts`) ya cubre los 4 orígenes frontend.

### 3.1 Volver a una versión anterior de motorizados o del panel de negocios

Los teléfonos y las tablets guardan cosas que el servidor todavía no sabe: entregas cobradas sin señal y pedidos manuales sin
confirmar. Una versión que no las entiende las deja sin enviar o las duplica. Si además se revierte la base, manda
`Docs/operacion/revertir-la-version-final.md`: ahí motorizados **no se baja**.

**Autoriza:** Jesús, para esa publicación exacta. **Lo hace y llama:** quien publica. **Cuándo:** fuera del horario de pedidos.

**Qué se publica.** Lo normal es una versión nueva que deshaga solo el cambio roto (`git revert` de ese commit), que conserva
todo lo guardado. Si no se puede, la mínima es `b87e5aa1` en las dos webs:

- **Cómo se publica:** desde una rama nueva creada en ese commit, con el despliegue normal de su proyecto (§3). Si nunca se
  desplegó, en Vercel no hay un despliegue anterior al que volver.
- **Ese commit tiene que seguir existiendo:** la rama se une con *merge*, no con *squash* ni *rebase*, o
  se etiqueta el commit antes.

| Versión | Motorizados: lo guardado sin señal | Panel: el pedido manual sin confirmar |
|---|---|---|
| `b87e5aa1` o posterior | Sale con su dueño, y un «soltar» viejo caduca | Lo reconoce y usa la misma clave |
| `c9479390` (motorizados), `a6aae8d4` (panel) | La entrega sale, pero **también un «soltar» de hace horas**: el pedido cambia de manos | No lo reconoce: avisa una vez y el siguiente toque lo crea con otra clave |
| `a0ef7091` (`main`, lo que hay en producción hasta esta entrega) y `66658c34` | No lo ve: no sale nada, tampoco los avisos de «no se registró» | No lo ve ni avisa: **lo duplica** |

`b87e5aa1` puede enviar una entrega antes que su recojo; el servidor la niega y se avisa.

Comprobado el 2026-12-25 ejecutando el código de cada versión con datos guardados por la actual; no en teléfonos.

**Por debajo de `b87e5aa1` no se publica.** Si Jesús lo autoriza igual, para motorizados:

1. Corre esta consulta, de solo lectura. Da los pedidos abiertos con motorizado y los cancelados en las últimas 48 h: a uno
   cancelado pudo llegarle la entrega cobrada, y el aviso vive en ese teléfono.

   ```sql
   select o.short_id, o.status, o.payment_intent, o.order_amount + o.delivery_fee as total, o.cancelled_at,
          d.full_name as motorizado, d.phone as tel_motorizado, b.name as negocio, b.phone as tel_negocio
     from public.orders o
     join public.drivers d on d.id = o.driver_id
     join public.businesses b on b.id = o.business_id
    where o.status not in ('delivered', 'cancelled')
       or (o.status = 'cancelled' and o.cancelled_at > now() - interval '48 hours')
    order by d.full_name, o.created_at;
   ```

2. **Llama a cada motorizado que salga**, y a los demás que trabajaron ese día: que abra la app **con señal**, espere un minuto y lea
   en voz alta cualquier aviso. Por cada pedido abierto: ¿ya lo entregó, y cómo le pagaron? Por cada cancelado: ¿llegó a
   entregarlo o a cobrar? Anota código, monto y forma de pago.
3. Repite la consulta. Se publica solo sin pedidos abiertos y con todos los cancelados preguntados. Si alguien no contesta, no se
   publica: su teléfono puede tener una entrega cobrada.
4. Publica, y que cada motorizado cierre la app del todo y la vuelva a abrir.
5. **Repite la consulta después de publicar**, y otra vez a los 15 minutos: alguien pudo tocar algo entre medias. Un pedido
   abierto que el motorizado dice haber entregado se registra de nuevo en su app, con la forma de pago real.
6. Al volver a la versión buena, lo guardado se compara solo con el servidor. Si el pedido ya se entregó con otra forma de pago, se
   le avisa al motorizado. Un dinero que no cuadre lo decide Jesús.

Para el panel de negocios no hay consulta que valga: un envío sin confirmar solo lo sabe esa tablet.

1. Antes de publicar, **llama a cada negocio abierto**: ¿algún pedido manual les dijo que no se pudo confirmar? Que lo busquen en
   Pedidos y en Historial. Si no está, que lo creen **ahora**, con la versión actual.
2. Publica y pide que recarguen el panel. Desde ahí, y mientras dure esa versión, un pedido manual que falle se busca en Pedidos
   antes de volver a escribirlo.
3. Después, corre esta consulta, de solo lectura, y llama por cada pareja que salga. Con el sí del negocio, el repetido se cancela.

   ```sql
   select b.name as negocio, b.phone as tel_negocio, x.short_id as primero, y.short_id as segundo,
          y.customer_name, y.created_at - x.created_at as separacion
     from public.orders x
     join public.orders y on y.business_id = x.business_id and y.id <> x.id and y.source = 'business_manual'
          and y.created_at between x.created_at and x.created_at + interval '2 hours'
          and (y.customer_phone = x.customer_phone or lower(btrim(y.customer_name)) = lower(btrim(x.customer_name)))
     join public.businesses b on b.id = x.business_id
    where x.source = 'business_manual' and x.created_at > now() - interval '24 hours'
      and x.status <> 'cancelled' and y.status <> 'cancelled'
    order by y.created_at desc;
   ```

**Por qué no se guarda también en el formato anterior de motorizados:** esa versión firma lo guardado con la cuenta que esté dentro,
lo descarta en silencio ante cualquier error del servidor y reescribe la lista entera, así que dos pestañas se la pisan.

## 4. DNS **[tú]**

Apunta el apex `tindivo.com` + los CNAME `api`/`negocios`/`motorizados`/`admin` a Vercel.

## 5. Inngest Cloud **[tú]**

- Sirve el endpoint `https://apiv2.tindivo.com/api/inngest`.
- Registra la app en Inngest Cloud con la signing key. Quita `INNGEST_DEV=1` en prod.
- Funciones: `order-acceptance-timeout`, `order-validation-timeout`, `order-prepay-timeout`,
  entre otras (la lista completa, en `apps/api/lib/inngest/functions.ts`). La versión final añade `apply-data-retention-cron`, que borra
  datos vencidos: **se pausa en cuanto aparece** ([`ventana-prod.md`](ventana-prod.md), paso 11).

## 6. Seeds de go-live

Parámetros operativos (`app_settings`) ya sembrados: `commissions` (delivery 1.50, pickup 1.00; migración `0125`), `delivery_bands`,
`timers`, `prepay_threshold` (80; DECISIONS §7; `0087`), `validation` (`amountThreshold` 80; lo siembra `supabase/migrations/0021_validation.sql`), `strikes` (2),
`platform_schedule` (lunes a domingo 18:00–23:00; migración `0087`), `coverage` (San Jacinto). El fondo de contingencia
ya no existe (migraciones `0077` y `0123`). Ajusta desde **Admin → Configuración**.

Crear los actores del piloto (necesitan cuenta Auth → vía Admin, no SQL puro):

1. **Admin → + Negocio**: crea *La Florencia* (capacidades: publica catálogo + delivery + recojo + usa moto Tindivo). Luego, como negocio, en **/configuracion** carga Yape/QR, ETA y horario; en **/menu** carga la carta.
2. **Admin → + Motorizado**: crea el motorizado del piloto.
3. **[tú]** Setea `NEXT_PUBLIC_SUPPORT_WHATSAPP` y `app_settings.support_whatsapp` con el número real (Admin → Configuración).

## 7. Contenido legal **[tú]**

`/terminos` y `/privacidad` (Ley 29733) ya tienen contenido base en la app cliente. Revisa con
asesoría legal antes de operar (cláusula de adelanto por apelación aprobada, ADR 0036; política de strikes).

## 8. Smoke post-deploy

1. `GET https://apiv2.tindivo.com/api/v1/health` → 200.
2. Las 4 apps cargan + se pueden instalar (PWA) en Android Chrome.
3. Flujo real: cliente nuevo → validación por llamada → aceptar → preparar → recoger → entregar (efectivo)
   → liquidación diaria (confirmar) → push recibido en cada paso (requiere HTTPS, ya disponible en prod).
4. Verifica que el push llega de verdad (paso 3 ya con VAPID secrets del Edge Function).

## 9. Observabilidad (opcional en piloto) **[tú]**

- Sentry (`SENTRY_DSN`) + UptimeRobot sobre `/health` de las 5 URLs.
- Cron `close-driver-shifts` (pg_cron, cada 15 min) ya activo: cierra disponibilidad fuera de horario.

## 10. Staging (`tindivo-dev`) **[tú]**

Para las apps nativas en desarrollo (D-14: nunca hablan con producción). Montado el 2026-10-22.

| Pieza | Dónde |
|---|---|
| Base | Supabase `tindivo-dev` (`jgziumvrtogguljhpdos`), con las migraciones de `develop` |
| API | Proyecto Vercel **aparte** `tindivo-api-staging` → `https://tindivo-api-staging.vercel.app` |
| Datos de prueba | `pnpm db:seed:staging -- --env-file <secretos>/staging.env --out-dir <secretos>` (PR #77): el mundo e2e (2 negocios con menú y horario, 2 motorizados, 3 clientes; sin admin) |
| Secretos | `C:\Users\<usuario>\tindivo-secretos` (`staging.env` y las carpetas `staging-credenciales-<fecha>\cuentas.md`; vale la más reciente) |
| Catálogo de prueba | La misma semilla siembra 4 negocios con carta, logo, portada y fotos (`seed-staging-catalog.ts`). **La apertura vale solo el día en que se corre** (`business_service_days`, 0154): para probar otro día, vuelve a correr la semilla. |
| Yape de prueba | Los 4 negocios del catálogo no tienen Yape, QR ni teléfono, y sus dueños no tienen cuenta de Auth (son solo filas de `users`/`user_roles`): esta semilla no recibe ni escribe ningún número. **No borres esas filas de `users` como «huérfanas»**: `businesses.user_id` es `on delete cascade` y arrastraría los negocios y sus cartas. Si quieres probar un cobro con un Yape tuyo, configúralo a mano desde el panel de Negocios (Configuración › «Cobros por Yape y Plin») con la cuenta Dueño E2E, **después** de sembrar: la semilla del mundo base (`seed-world.ts`, preexistente) vuelve a escribir sus números de ejemplo en ese negocio cada vez que se corre. |

**Vercel.** La rama de producción del proyecto es **`develop`** (*Settings › Environments › Production › Branch
Tracking*). Las tres variables (`NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY` como *Config*;
`SUPABASE_SERVICE_ROLE_KEY` como *Secret*) van **solo en Production**. Sin Twilio (verificar teléfonos nuevos responde
«no disponible»: se prueba con las cuentas sembradas) y sin Inngest (los pedidos se crean, las automatizaciones no
corren). Ver [la trampa de las variables de Preview con rama](trampas.md#una-variable-de-preview-con-rama-bloquea-esa-rama-en-producción).

**El cuidado que no se puede olvidar: cada push a `develop` redespliega la API de staging.** Si ese push trae una
migración nueva y `tindivo-dev` no la tiene, la API de staging corre código que espera un esquema que no existe y se
rompe (la app Android deja de funcionar sin que nadie haya tocado la app). Por eso:

1. Toda migración que entre en `develop` se aplica **también a `tindivo-dev`**, en el mismo paso en que se integra (o
   antes): `supabase db push --db-url "<URI de tindivo-dev>"` desde `develop` actualizado (en remoto, solo con
   `db push`: `supabase/AGENTS.md`). La URI vive en los secretos, nunca en el chat ni en el repo.
2. Comprobar: `supabase migration list --db-url "<URI de tindivo-dev>"` termina en la misma versión que
   `supabase/migrations/` de `develop`; y `GET https://tindivo-api-staging.vercel.app/api/v1/config` → 200.
   **El 200 no dice qué versión responde.** Mira también en el commit de GitHub que `tindivo-api-staging` diga «Deployment
   has completed». El 2026-12-28 Vercel no registró el push que traía la API, y el siguiente, solo de la web, lo saltó
   («Skipped - Not affected»): la base quedó nueva y la API vieja. Se arregla con un push que toque `apps/api`.
3. Las migraciones que traen datos (como la 0088, que fijaba `push_dispatch` a la `send-push` de producción) se revisan
   antes: en staging `push_dispatch` está **anulado a propósito** y debe seguir así.
4. Una migración que necesite datos de prueba nuevos → volver a correr el seed (es idempotente; rota las contraseñas).

**Rotar la service role de staging.** El seed solo acepta la clave cuya SHA-256 está fijada en
`apps/api/scripts/staging-target.ts` (`STAGING_SERVICE_KEY_SHA256`): si se rota, hay que actualizar esa constante (y
en Vercel y en `staging.env`).

---

**Estado del repo:** todas las fases funcionales (A–I) implementadas y verificadas e2e. Migraciones
0001–0029 en `supabase/migrations/`. Edge Function `send-push` desplegado. Falta solo lo marcado **[tú]**.
