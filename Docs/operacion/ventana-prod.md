# Ventana de producción: de `main` (0271) a la versión final (0317)

> Verificado: 2026-12-27 · contra `origin/main` = `a0ef7091` y `fix/vf-r4-guia` (base `b4589d08`), con la base local en la
> `0313` y la documentación oficial de Vercel, Supabase e Inngest · **nunca se ha ejecutado; ninguna consulta se ha corrido
> contra producción (sin verificar)** · sin firmar por Codex · el 2026-12-28 se sumaron la `0314`, la `0315`, la `0316` y la `0317`, con sus filas y consultas,
> la hora de la copia (paso 5), la fila 23 del semáforo y cómo se sale del freno (paso 20)

Lleva producción (`tindivo-prod`, `zpnipajgwfthxhdtzhly`) de lo que hay hoy a la versión final: 38 migraciones, los avisos
(`send-push`), la API, las cuatro webs y, al final, la app Android. Sustituye a la guía firmada para `66658c34` y 22
migraciones, que nunca se ejecutó y ya no vale.

**Cómo se usa.** Sigue los pasos en orden. Cada uno dice quién, qué hace, qué debe ver, cuánto espera y qué hacer si no sale.
Si algo no coincide con «Debes ver», **para ahí**: no pases al siguiente. «Jesús» es quien toca producción; «Claude» lee las
salidas contigo y no toca nada.

**`<FIRMADO>`** es el commit completo (40 letras y números) que firme Codex. Escríbelo aquí antes de empezar: `____________`.

## Lo que tienes que saber en un minuto

- **Un solo punto de no retorno: el paso 6** (`supabase db push`). Antes, se abandona sin daño. Después, **se arregla hacia
  adelante**: no hay botón para volver a la base de hoy.
- **La web del cliente se cierra en el paso 3 y se abre en el 17.** La de hoy se rompe en cuanto entra la `0276`. De lunes a viernes no
  cuesta ventas antes de las 18:00: con los restaurantes cerrados nadie puede pedir. **A las 18:00 tiene que estar abierta.**
- **La prueba tiene dos partes:** de mañana, lo que se puede con los restaurantes cerrados (paso 18); desde las 18:00, los primeros
  pedidos reales (paso 20). Los horarios de producción **no se tocan** para probar antes.
- **La API y las webs no salen juntas.** Se construyen todas y tú las promueves a mano: **API → motorizados → panel → admin →
  cliente**. Si el panel nuevo sale antes de que un motorizado recargue su app, **el cliente puede pagar dos veces**.
- **Cuándo:** de lunes a miércoles, desde las 9:00 de Lima, con la copia de respaldo sacada antes, desde las 8:00. Nunca de 18:00 a 23:00. Si a las 12:00 no has llegado al paso 6,
  déjalo para otro día. Esa noche tienes que estar libre de 18:00 a 23:00.

### Cuánto dura

**No hay un total medido.** Reserva la mañana entera (8:00 a 13:00) y la noche. Lo único que se sabe:

| Parte | Tiempo |
|---|---|
| Aplicar las 38 migraciones | 2,5 s con las 34 primeras, en un ensayo local con datos inventados. En producción, **sin medir** |
| Esperas fijas | 1 min (paso 8) y 16 min (paso 9, mientras Vercel construye) |
| Copia de respaldo | **Sin medir.** Su guía calcula unos 15 min |
| Construir las 5 apps | **Sin medir.** Lo sabrás la víspera (A7) |
| Llamar a motorizados y negocios | **Sin medir.** Será lo más largo |

## Antes: la víspera

Nada de esto cambia lo que ven los clientes. Todo se hace la víspera, menos la copia (A3), que es de la misma mañana.

### A1 · Lo que tiene que estar listo
**Quién:** Jesús y Claude. Si falta uno, no hay ventana.

- [ ] Codex firmó el código (`<FIRMADO>`) y esta guía, sin condiciones abiertas (`Docs/operacion/codex-auditor.md`).
- [ ] Aprobaste **por escrito** lo que toca dinero: `0275`, `0283`, `0285`, `0286`, `0295`, `0302` a `0306`, `0308` a `0311`, `0314`, `0316`, `0317`.
- [ ] Pruebas en verde sobre `<FIRMADO>`: `pnpm test:e2e`, `pnpm db:cycle` y el ensayo de
  [`revertir-la-version-final.md`](revertir-la-version-final.md) («Ensayo local»).
- [ ] **La restauración está probada con una copia real de producción:** Jesús corrió el ensayo de
  [`copia-de-produccion.md`](copia-de-produccion.md) §7 y la última línea dice `RESTAURACIÓN PROBADA: base y archivos` **y** `copia de PRODUCCIÓN`. Puede
  ser con una copia de otro día. Si dice `SOLO la base`, no vale. Fecha y copia: `____________`. **Si no se hizo, la única alternativa** es que Jesús escriba aquí que acepta aplicar la base sin
  saber si la copia se puede restaurar: `____________`. Con las dos líneas en blanco no hay ventana. El ensayo que ya se hizo, con datos
  inventados, no vale para esta casilla.
- [ ] `supabase --version` dice `2.109.1`. **No la actualices:** el ensayo se hizo con esa y otra puede comportarse distinto.
- [ ] La lista de migraciones es la de esta guía. En Git Bash, desde una carpeta limpia en ese commit:

```bash
cd "/d/Tinkuy Creativo/Proyectos/Tindivo/Code/tindivo-v2"
git fetch origin
git worktree add --detach ../tindivo-v2-ventana <FIRMADO>
cd ../tindivo-v2-ventana
git status --short                                              # nada
git merge-base --is-ancestor origin/main HEAD && echo "bien"    # bien
ls supabase/migrations | awk 'substr($0,1,4) >= "0272"' | wc -l # 38
ls supabase/migrations | tail -1                                # 0317_…
```

**Si no sale 38 o la última no es la `0317`:** para. Alguien añadió una migración y esta guía hay que actualizarla.

`<FIRMADO>` tiene que incluir `c7f367e4` (dos envíos a la vez del mismo cliente ya no crean dos pedidos; va dentro de la `0304`, no añade
ninguna migración): `git merge-base --is-ancestor c7f367e4 HEAD && echo "bien"`. Falta un cambio que tampoco mueve ningún paso:
`GET /customer/orders/attempts/{key}` devolverá también el `status` del pedido.

**El freno, `apagar`: obligatorio.** Si de noche alguien fuera a cobrar dos veces, impide confirmar más pagos por adelantado. Se prepara
hoy, aparte, porque sin firma no se puede usar:

```bash
git worktree add -b ventana/apagar ../tindivo-v2-apagar <FIRMADO>
cd ../tindivo-v2-apagar
node scripts/version-final-recuperacion.mjs armar apagar 0318
git add supabase/migrations && git commit -m "ventana: apagar la confirmacion del pago unico"
supabase link --project-ref zpnipajgwfthxhdtzhly
```

**Debes ver:** un archivo nuevo, `0318_se_apaga_la_confirmacion_del_pago.sql`. Codex firma ese commit. **No lo apliques ni lo subas a
`main`:** solo se usa si el paso 20 lo manda, y nunca antes del 7. **Sin el freno firmado no hay ventana.**

### A2 · Enlazar el proyecto correcto
**Quién:** Jesús, en `tindivo-v2-ventana`.

```bash
supabase link --project-ref zpnipajgwfthxhdtzhly
supabase migration list --linked
```

**Debes ver:** la columna del remoto llega a `0271`, y de la `0272` a la `0317` está vacía. **Si no:** para. Si aparece alguna
`0302` o mayor en el remoto, tiene una versión vieja y el cambio tiene que ir de otra forma.

### A3 · Copia de respaldo
**Quién:** Jesús, en su propia ventana de Git Bash. **Cómo:** [`copia-de-produccion.md`](copia-de-produccion.md).
**Cuándo:** **la misma mañana de la ventana, a las 8:00.** Solo vale una de ese día, entre las 05:00 y las 12:00: la de la víspera puede no llevar
todos los pedidos y cobros de la noche. El paso 5 lo comprueba.
**Debes ver:** `Parte 1: OK` y la parte 2 completa. Termina en `COPIA PARCIAL` por «sin configuración externa»: si es el único
motivo, vale. **Si no:** no hay ventana. Es lo único que devuelve un dato borrado. Que se puede restaurar lo dice la casilla de A1, no este paso.

Guarda además estas capturas (la copia no las trae): Supabase → Authentication (Providers, URL Configuration, Hooks, Sessions),
la lista de Edge Functions, `supabase secrets list --project-ref zpnipajgwfthxhdtzhly` (solo nombres), y la lista de
funciones de Inngest.

### A4 · Que Vercel no publique solo
**Quién:** Jesús. En **cada** proyecto: `tindivo-api`, `tindivo-motorizados`, `tindivo-negocios`, `tindivo-admin` y
`tindivo-customer` (y cualquier otro que construya este repositorio).

1. **Settings → Environments → Production → Branch Tracking.** Comprueba que la rama es `main`.
2. Apaga **«Auto-assign Custom Production Domains»** y guarda.

**Debes ver:** el interruptor apagado en los cinco. Desde ahí, lo que llega a `main` se construye y queda como **Staged**, con las
variables de producción, y no cambia ningún dominio hasta que pulses **Promote**
([documentación de Vercel](https://vercel.com/docs/deployments/promoting-a-deployment)).
**Si no encuentras el interruptor en alguno:** no hay ventana; sin él, los cinco salen a la vez.

**Ojo con la dirección `….vercel.app` de cada proyecto:** Vercel avisa de que puede servir la versión nueva **antes** de promoverla. Los
dominios `tindivo.com` no cambian. Que nadie use esas direcciones, y comprueba en `tindivo-api` → Production que no existan
`ALLOW_VERCEL_PREVIEWS` ni `ALLOWED_ORIGINS`: sin ellas, la API no acepta desde ahí ningún cambio, tampoco confirmar un pago.

### A5 · Variables y secretos
**Quién:** Jesús. Van **antes** de construir: quedan dentro de cada versión. Solo se miran los nombres; ningún valor va al chat.

- [ ] Las cinco apps tienen las variables de [`deploy.md`](deploy.md) §1.
- [ ] `tindivo-api`: `OPS_ALERT_SECRET`. Si están las tres `TWILIO_*`, también `OTP_PHONE_HMAC_SECRET`, `UPSTASH_REDIS_REST_URL`
  y `UPSTASH_REDIS_REST_TOKEN`: sin ellas la API **no se construye**.
- [ ] Settings → Build & Development → Build Command de `tindivo-api`: sin sobrescribir.
- [ ] Secretos de `send-push`: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `OPS_ALERT_SECRET` (el mismo valor que en la
  API). Sin uno de estos cuatro no hay ventana.
- [ ] `FCM_SERVICE_ACCOUNT_JSON`: si falta, la ventana sigue, pero la app Android no recibe avisos y **no se publica**.
- [ ] Supabase → Authentication → Sessions: «Time-box user sessions» e «Inactivity timeout» en `0`, y «Single session per user»
  apagada. Con cualquiera puesta no se aplica la `0312`: los aparatos dejarían de recibir avisos solos.

### A6 · Preparar el cierre de la web del cliente
**La web del cliente no tiene modo de mantenimiento.** Lo más simple, sin programar nada, es una regla del Firewall de Vercel.
**Quién:** Jesús, en el proyecto `tindivo-customer`.

1. **Firewall → ⋯ → Configure → Add New… → Rule.** Nombre: `ventana`.
2. Cuatro condiciones, todas unidas con **AND**. Las tres últimas dejan pasar el seguimiento, para que quien ya pidió o pagó lo vea:

   | Campo | Operador | Valor |
   |---|---|---|
   | `Hostname` | `Is any of` | `www.tindivo.com`, `tindivo.com` |
   | `Request Path` | `Does not start with` | `/pedido` (vale también para `/pedidos`) |
   | `Request Path` | `Does not start with` | `/entregas/` |
   | `Request Path` | `Does not start with` | `/_next/` |

3. **Then** `Log`. **Save Rule → Review Changes → Publish.**
4. En tu teléfono, **con tu sesión iniciada**, abre `www.tindivo.com` y luego `www.tindivo.com/pedidos`. Sin sesión, `/pedidos` te manda a
   `/entrar`, que la regla sí cierra, y parecería que falla.
5. **Firewall → Traffic**, elige la regla `ventana` y mira la lista **Request Paths**
   ([documentación](https://vercel.com/docs/vercel-firewall/firewall-observability)).

**Debes ver:** `/` en la lista, y ninguna ruta que empiece por `/pedido`. Mira las rutas, no el número: `/pedidos` puede pedir otras páginas
por detrás y subir la cuenta. La web funciona igual. Mañana solo cambias `Log` por `Deny`
([reglas](https://vercel.com/docs/vercel-firewall/vercel-waf/custom-rules)): el efecto es inmediato. Quien entre verá un «acceso
denegado» de Vercel, feo pero seguro.

**Si no puedes crear la regla, plan B:** Settings → General → **Pause Project**
([documentación](https://vercel.com/docs/projects/managing-projects)): todos ven un error 503, **también quien sigue un pedido**. Vercel no dice si se puede promover
con el proyecto en pausa, así que en el paso 15 tendrías que reanudarlo primero, y durante un momento se vería la web vieja.

### A7 · Subir el código y ver que construye
**Quién:** Jesús.

```bash
git push origin <FIRMADO>:refs/heads/ventana/0317
gh pr create --draft --base main --head ventana/0317 --title "Ventana 0317" --body "No unir: se publica con la guía de la ventana."
```

El PR hace falta: subir solo la rama no lanza las pruebas (`.github/workflows/ci.yml` corre con un PR o en `main`, `staging` y
`develop`). **Nadie pulsa «Merge»** hasta el paso 10.

**Debes ver:** las pruebas de GitHub en verde, y en Vercel una vista previa **Ready** de API, motorizados, panel y admin.
**Apunta cuánto tardó cada una**: es la única medida que tendrás. La web del cliente no hace vista previa (solo construye
`main`): por eso Claude corre antes `pnpm --filter @tindivo/customer build` en local. Una vista previa «Ignored» no prueba nada.
**Si alguna falla:** no hay ventana hasta corregirlo y volver a firmar.

### A8 · Las consultas de solo lectura
**Quién:** Jesús, en el SQL Editor de `tindivo-prod`. Pega cada bloque entero. No cambian nada. Se corren la víspera y
**otra vez** en el paso 2.

**Consulta 1 · Semáforo.** La columna `bien` tiene que salir `true` en todas las filas.

```sql
-- ventana:pre-semaforo
select n, que, dio, debe, dio is not distinct from debe as bien from (
  select 1, 'Última migración', (select max(version) from supabase_migrations.schema_migrations), '0271'
  union all select 2, 'Confirmar pago único todavía no existe',
    (to_regprocedure('public.confirm_delivery_payment(uuid,uuid)') is null)::text, 'true'
  union all select 3, 'Celulares verificados con mal formato (0277)',
    (select count(*)::text from public.customer_profiles
      where phone_verified_at is not null and (phone is null or phone !~ '^[+]519[0-9]{8}$')), '0'
  union all select 4, 'Extensiones pg_cron, pg_net y unaccent',
    (select count(*)::text from pg_extension where extname in ('pg_cron', 'pg_net', 'unaccent')), '3'
  union all select 5, 'Corte de avisos válido (0272)',
    (select (jsonb_typeof(value) = 'string' and (value #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ]')::text
       from public.app_settings where key = 'push_claim_since'), 'true'
  union all select 6, 'Dirección de send-push válida (0272)',
    (select ((value ->> 'url') like 'https://zpnipajgwfthxhdtzhly.supabase.co/functions/v1/%send-push'
             and length(value ->> 'anonKey') > 0)::text
       from public.app_settings where key = 'push_dispatch'), 'true'
  union all select 7, 'push_retry todavía no existe',
    (select count(*)::text from public.app_settings where key = 'push_retry'), '0'
  union all select 8, 'Plazos de retención todavía no existen (0284)',
    (select count(*)::text from public.app_settings where key = 'data_retention'), '0'
  union all select 9, 'Promo de envío gratis apagada (0295)',
    (select coalesce(bool_or((value ->> 'active')::boolean), false)::text
       from public.app_settings where key = 'promo_free_delivery'), 'false'
  union all select 10, 'Permisos de Auth sobre public (0271)',
    (select count(*)::text from information_schema.role_table_grants
      where grantee = 'supabase_auth_admin' and table_schema = 'public'), '0'
  union all select 11, 'Tablas de otro dueño que el navegador puede escribir (0307)',
    (select count(*)::text from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and c.relowner <> 'postgres'::regrole
        and (has_any_column_privilege('anon', c.oid, 'INSERT, UPDATE')
          or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE')
          or has_any_column_privilege('authenticated', c.oid, 'INSERT, UPDATE')
          or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE'))), '0'
  union all select 12, 'Permisos de escritura por columna, sin contar los 7 de la fila 20 (0307)',
    (select count(*)::text from pg_attribute a
       join pg_class c on c.oid = a.attrelid cross join lateral aclexplode(a.attacl) x
      where c.relnamespace = 'public'::regnamespace and not a.attisdropped
        and x.grantee in ('anon'::regrole, 'authenticated'::regrole)
        and x.privilege_type in ('INSERT', 'UPDATE')
        and not (c.relname = 'customer_profiles' and x.grantee = 'authenticated'::regrole
             and x.privilege_type = 'UPDATE' and a.attname in ('full_name', 'phone', 'default_address',
               'default_reference', 'default_coordinates_lat', 'default_coordinates_lng',
               'default_location_accuracy_m'))), '0'
  union all select 13, 'Permisos de escritura para PUBLIC (0307)',
    (select count(*)::text from pg_class c cross join lateral aclexplode(c.relacl) x
      where c.relnamespace = 'public'::regnamespace and x.grantee = 0
        and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and x.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')), '0'
  union all select 14, 'Aislamiento por defecto (0308 a 0310)',
    current_setting('default_transaction_isolation'), 'read committed'
  union all select 15, 'Apelación por pagar que ya tiene devolución (0310)',
    (select count(*)::text from public.reports r
      where r.appeal_status = 'approved' and r.refund_status = 'pending'
        and exists (select 1 from public.business_charges c
                     where c.order_id = r.order_id and c.charge_type = 'refund_charge')), '0'
  union all select 16, 'Sesiones de Auth: se pueden enlazar (0312)',
    has_table_privilege('postgres', 'auth.sessions', 'references')::text, 'true'
  union all select 17, 'Sesiones de Auth: clave primaria (0312)',
    (exists (select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
              where c.conrelid = 'auth.sessions'::regclass and c.contype = 'p' and cardinality(c.conkey) = 1
                and a.attname = 'id' and a.atttypid = 'uuid'::regtype))::text, 'true'
  union all select 18, 'Sesiones de Auth: enlaces ajenos (0312)',
    (select count(*)::text from pg_constraint
      where confrelid = 'auth.sessions'::regclass and connamespace <> 'auth'::regnamespace), '0'
  union all select 19, 'Avisos: disparadores de borrado (0312)',
    (select count(*)::text from pg_trigger
      where tgrelid in ('public.push_subscriptions'::regclass, 'public.push_devices'::regclass)
        and not tgisinternal and tgtype & 8 = 8), '0'
  union all select 21, 'Sesiones de Auth: se puede poner el disparador (0315)',
    has_table_privilege('postgres', 'auth.sessions', 'trigger')::text, 'true'
  union all select 22, 'Permisos por defecto que abrirían las tablas nuevas (0307)',
    (select count(*)::text from pg_default_acl d cross join lateral aclexplode(d.defaclacl) x
      where d.defaclrole = 'postgres'::regrole and d.defaclobjtype = 'r'
        and x.privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
        and ((d.defaclnamespace = 0 and x.grantee in (0, 'anon'::regrole, 'authenticated'::regrole))
          or (d.defaclnamespace = 'public'::regnamespace and x.grantee = 0))), '0'
  union all select 23, 'Postgres 17 o más nuevo (sin él, el freno y la reversión fallan)',
    (current_setting('server_version_num')::int >= 170000)::text, 'true'
  union all select 20, 'Los 7 permisos conocidos de customer_profiles (0004; los quita la 0276)',
    (select count(*)::text from pg_attribute a cross join lateral aclexplode(a.attacl) x
      where a.attrelid = 'public.customer_profiles'::regclass and not a.attisdropped
        and x.grantee = 'authenticated'::regrole and x.privilege_type = 'UPDATE'
        and a.attname in ('full_name', 'phone', 'default_address', 'default_reference',
          'default_coordinates_lat', 'default_coordinates_lng', 'default_location_accuracy_m')), '7'
) t(n, que, dio, debe) order by n;
```

**Si alguna fila sale `false`**, no sigas. Las que más pueden pasar:

| Fila | Qué significa | Qué se hace |
|---|---|---|
| 3 | La `0277` se negaría | Se corrige cada celular, uno por uno, con tu decisión |
| 7 u 8 | Alguien ya puso ese ajuste; las migraciones no lo pisan | Enséñaselo a Claude antes de seguir |
| 9 | La promo está encendida (la `0187` la sembró así) | Tú decides. Para apagarla: `update public.app_settings set value = jsonb_set(value, '{active}', 'false'::jsonb), updated_at = now() where key = 'promo_free_delivery';` |
| 11 a 13, 22 | La `0307` se negaría | El detalle, con las consultas de [`deploy.md`](deploy.md) §0.2 |
| 15 | Ese pedido quedaría con dos devoluciones | Se resuelve ese caso antes |
| 16 a 19 | La `0312` no es segura | Se mira antes; no se aplica |
| 21 | Supabase ya no deja poner disparadores en `auth.sessions`: la `0315` fallaría, sola y al final, sin dejar nada a medias | Se mira antes; no se aplica |
| 20 | Alguien tocó los permisos de `customer_profiles` a mano | Enséñaselo a Claude: producción no es como se cree |
| 23 | Los archivos de `apagar` y de revertir usan un límite de tiempo (`transaction_timeout`) que solo existe desde Postgres 17: no se aplicarían | No hay ventana: te quedarías sin freno |

**Consulta 2 · Números que tú aceptas.** Apunta cada uno; los marcados «sin vuelta» se pierden de verdad.

```sql
-- ventana:pre-numeros
select n, que, cuanto from (
  select 1, 'SIN VUELTA · Clientes que tendrán que verificar otra vez su celular, por repetido (0277)',
    (select count(*)::text from public.customer_profiles
      where phone_verified_at is not null and phone in (
        select phone from public.customer_profiles where phone_verified_at is not null
         group by phone having count(*) > 1))
  union all select 2, 'SIN VUELTA · Comentarios de reseñas de cuentas borradas que se borran (0284)',
    (select count(*)::text from public.order_reviews r
       join public.orders o on o.id = r.order_id join public.users u on u.id = o.customer_user_id
      where r.customer_user_id is null and r.comment is not null and u.deleted_at is not null)
  union all select 3, 'SIN VUELTA · Traslado de celular encendido; la 0293 lo apaga',
    coalesce((select value::text from public.app_settings where key = 'phone_transfer_enabled'), 'no existe')
  union all select 4, 'Faltas de hace más de 24 meses que dejan de contar (0286)',
    (select count(*)::text from public.customer_strikes where created_at < now() - interval '24 months')
  union all select 5, 'Direcciones sin uso en 24 meses que dejan de dar confianza (0286)',
    (select count(*)::text from public.address_directory
      where greatest(last_used_at, updated_at, created_at) < now() - interval '24 months')
  union all select 6, 'Códigos por celular en 24 h; si existe, se respeta (0293)',
    coalesce((select value::text from public.app_settings where key = 'phone_code_max_per_24h'), 'no existe')
  union all select 7, 'Minutos para validar hoy; pasan a 8 (0305)',
    coalesce((select value ->> 'validationMinutes' from public.app_settings where key = 'timers'), 'no existe')
  union all select 8, 'Negocios a los que se les corrige el saldo (0308)',
    (select count(*)::text from public.businesses b
      where b.balance_due is distinct from coalesce((select sum(c.amount) from public.business_charges c
             where c.business_id = b.id and c.status = 'pending'), 0))
  union all select 9, 'Apelaciones aprobadas sin devolver; esos clientes pueden quedar sin pedir (0304)',
    (select count(*)::text from public.reports where appeal_status = 'approved' and refund_status = 'pending')
  union all select 10, 'Cuentas de cliente creadas por correo (0279 no las corrige)',
    (select count(*)::text from auth.users u where u.raw_app_meta_data ->> 'provider' = 'email'
        and not exists (select 1 from public.user_roles r
                         where r.user_id = u.id and r.role in ('business', 'driver', 'admin')))
  union all select 11, 'Pedidos abiertos ahora',
    (select count(*)::text from public.orders where status::text not in ('delivered', 'cancelled'))
  union all select 12, 'Entregas abiertas ahora',
    (select count(*)::text from public.courier_orders where status::text not in ('delivered', 'cancelled'))
  union all select 13, 'Horario de reparto (los motorizados solo se ponen disponibles dentro)',
    coalesce((select concat(value -> 'days', ' ', value ->> 'startHHMM', '-', value ->> 'endHHMM')
                from public.app_settings where key = 'platform_schedule'), 'no existe')
  union all select 14, 'Horario de Tindivo Entregas',
    coalesce((select concat(value -> 'hours' -> 'days', ' ', value -> 'hours' ->> 'start', '-', value -> 'hours' ->> 'end')
                from public.app_settings where key = 'courier'), 'no existe')
  union all select 15, 'Registros de avisos de cuentas sin ninguna sesión abierta, que se quitan (0315); vuelven al entrar',
    ((select count(*) from public.push_subscriptions p where not exists (select 1 from auth.sessions s where s.user_id = p.user_id))
     + (select count(*) from public.push_devices d where not exists (select 1 from auth.sessions s where s.user_id = d.user_id)))::text
  union all select 16, 'Tarifas de envío; con más de dos decimales se redondean a lo que ya se cobra (0316)',
    coalesce((select value::text from public.app_settings where key = 'delivery_bands'), 'no existe')
  union all select 17, 'Cuentas borradas con una devolución por cobrar o un reclamo abierto: su comprobante esperará (0317)',
    (select count(distinct u.id)::text from public.users u join public.orders o on o.customer_user_id = u.id
      where u.deleted_at is not null and o.comprobante_prepago_url is not null
        and (exists (select 1 from public.business_charges c
                      where c.order_id = o.id and c.charge_type = 'refund_charge' and c.status = 'pending')
          or exists (select 1 from public.fraud_coverage_claims f where f.order_id = o.id and f.status = 'pending')
          or exists (select 1 from public.reports r where r.order_id = o.id and r.status = 'open'
                       and r.type not in ('no_show', 'strike_reactivation'))))
) t(n, que, cuanto) order by n;
```

Por qué importan: quien pierde la verificación (fila 1) no puede pedir hasta verificar de nuevo, y puede tener que pagar por
adelantado. Si la fila 9 no es 0, registra esas devoluciones **antes** de la ventana o avisa a esos clientes. Las filas 13 y 14 tienen
que incluir ese día, de 18:00 a 23:00; si no, elige otro día.

### A9 · Avisar
**Quién:** Jesús.

- **A los negocios:** «Mañana por la mañana la web de pedidos estará cerrada; a las 18:00 abre como siempre. ¿Tú abres antes? Te llamaré
  para que recargues el panel».
- **A todos los motorizados**, trabajen o no ese día: «Mañana te llamo para que cierres la app del todo y la abras de nuevo».
- Queda con un negocio y un motorizado para las 18:00.
- **Consigue un número de celular que no esté en Tindivo**, con el teléfono a mano para leer el SMS, y una cuenta de Google nueva. Son para
  el paso 18: el tuyo ya está en tu cuenta y no se puede pasar a otra.

La lista de motorizados. La usas en el paso 13:

```sql
-- ventana:motorizados
select d.full_name, d.phone,
       (select string_agg(b.name, ', ' order by b.name) from public.driver_restaurants dr
          join public.businesses b on b.id = dr.business_id where dr.driver_id = d.id) as locales,
       (select count(*) from public.orders o where o.driver_id = d.id
           and o.status not in ('delivered', 'cancelled')) as pedidos_abiertos
  from public.drivers d
 where exists (select 1 from public.driver_restaurants dr where dr.driver_id = d.id)
 order by d.full_name;
```

## Durante

Claude abre un registro fuera del repositorio con la hora de cada paso y la salida que pegues.

### 1 · Sí o no
**Quién:** Jesús. A1 a A9 hechos, también la copia de esta mañana (A3), son al menos las 9:00, Vercel, Supabase e Inngest sin incidentes en sus páginas de estado, y tienes
la mañana libre. **Si algo falta:** otro día. No cuesta nada.

### 2 · Repetir las consultas
**Quién:** Jesús. A8 otra vez. **Debes ver:** el semáforo entero en `true`, los números que ya aceptaste y pocos pedidos abiertos.
**Si no:** para; todavía no ha cambiado nada.

### 3 · Cerrar la web del cliente
**Quién:** Jesús. Primero, que no quede ningún pedido de la web esperando algo:

```sql
-- ventana:pedidos-web
select short_id, status, payment_intent, payment_proof_status, customer_name, customer_phone, created_at
  from public.orders
 where source = 'customer_pwa' and status in ('validando', 'pending_acceptance', 'awaiting_payment')
 order by created_at;
```

**Debes ver:** cero filas. **Si hay alguna:** espera a que el negocio la resuelva o venza sola (son minutos). Si el cliente ya pagó, que el
negocio lo confirme antes. No sigas con una abierta.

Después, Firewall de `tindivo-customer` → regla `ventana` → `Log` por `Deny` → **Review Changes → Publish**. Espera un minuto.
**Debes ver**, en tu teléfono con datos (no con el wifi) y **con tu sesión iniciada**: `www.tindivo.com` y `tindivo.com` bloqueadas, y
`www.tindivo.com/pedidos` abierta. Repite la consulta: cero filas.
**Si la portada sigue abierta:** revisa los dos nombres en la regla; si no, plan B de A6. **Si `/pedidos` te manda a `/entrar` y sale
bloqueada:** no tienes sesión; la regla está bien.

### 4 · Proteger los avisos
**Quién:** Jesús, en el SQL Editor. Evita avisos repetidos mientras conviven la función vieja y la base nueva.

```sql
-- ventana:lease-900
insert into public.app_settings (key, value) values ('push_retry', '{"leaseSeconds": 900}'::jsonb)
on conflict (key) do nothing;
select value from public.app_settings where key = 'push_retry';
```

**Debes ver:** `{"leaseSeconds": 900}`. **Si sale otra cosa:** para.

### 5 · Comprobar la copia y ensayar sin aplicar
**Quién:** Jesús, en `tindivo-v2-ventana`. **Primero, la copia** (A3): que esté entera y de cuándo es. No pide la clave.

```bash
bash scripts/prod-restore/comprobar-copia.sh
```

**Debes ver:** la carpeta, la hora de Lima y, al final, una de dos:

| Dice | Qué haces |
|---|---|
| `BIEN` | Es de hoy, de entre las 05:00 y las 12:00, y está entera: sigue |
| `PARA` | No vale; al lado dice por qué. Saca otra |

La web ya está cerrada: si hay que sacar otra, es ahora (A3), y repites la orden. Si no te da tiempo antes de las 12:00, abandona como dice abajo.

**Después, el ensayo:**

```bash
git rev-parse HEAD                      # <FIRMADO>, completo
supabase db push --linked --dry-run
```

**Debes ver:** exactamente 38 archivos, de la `0272` a la `0317`. **Si lista otros, o pide `--include-all`:** para. Nunca uses
`--include-all` aquí.

**Para abandonar aquí** (o en cualquier punto antes del 6), deshaz las tres cosas, en este orden:

1. Lo del paso 4, para que la próxima vez no haya una sorpresa. Solo borra la fila si nadie la cambió:

   ```sql
   -- ventana:abandonar
   delete from public.app_settings where key = 'push_retry' and value = '{"leaseSeconds": 900}'::jsonb;
   select count(*) as quedan from public.app_settings where key = 'push_retry';
   ```

   **Debes ver:** `quedan` en 0.
2. Regla `ventana` de vuelta en `Log` → **Publish**. La web abre.
3. «Auto-assign Custom Production Domains» encendido otra vez en los cinco proyectos. Si no, el próximo arreglo que llegue a `main` no se
   publicará y nadie sabrá por qué.

---

### 6 · ⛔ PUNTO DE NO RETORNO · Aplicar la base
**Quién:** Jesús. Antes de pulsar Enter, di en voz alta: «copia comprobada, web cerrada, 38 archivos».

```bash
supabase db push --linked
```

Pregunta una vez; responde `y`. **Debes ver:** 38 líneas `Applying migration…` y `Finished`. **Espera:** en local son 2 s; en
producción, sin medir. Copia toda la salida en el registro.

**Si pasa un minuto sin avanzar**, otra sesión ocupa una tabla. Las migraciones esperan **sin límite** y la CLI no deja
ponerles uno. **No pulses `Ctrl+C` ni cierres la terminal:** la base no se entera y la migración
**se aplica sola** cuando la tabla se libera. Mira quién espera a quién, en otra pestaña del SQL Editor:

```sql
-- ventana:bloqueos
select a.pid, a.usename, a.state, now() - a.query_start as lleva, pg_blocking_pids(a.pid) as bloqueado_por,
       left(a.query, 100) as consulta
  from pg_stat_activity a
 where a.datname = current_database() and a.pid <> pg_backend_pid()
   and (cardinality(pg_blocking_pids(a.pid)) > 0
     or a.pid in (select unnest(pg_blocking_pids(b.pid)) from pg_stat_activity b))
 order by a.query_start;
```

La migración es la fila con `bloqueado_por` lleno y una consulta como `alter table`, `create index` o `revoke`. Espera 3 minutos. Si sigue
igual, **cancélala desde la base**, con el `pid` de **esa** fila, no el de quien la bloquea:

```sql
select pg_cancel_backend(<pid de la migración>);
```

**Debes ver:** `true`, y en la terminal `canceling statement due to user request`. Esa migración no
deja nada. Trátalo como un fallo y sigue abajo.

**Antes de repetir el comando, siempre** (sobre todo si se cortó internet o se cerró la terminal):

```sql
-- ventana:antes-de-repetir
select (select max(version) from supabase_migrations.schema_migrations) as ultima,
       (select count(*) from pg_stat_activity where cardinality(pg_blocking_pids(pid)) > 0) as esperando,
       (select count(*) from pg_stat_activity where usename like '%postgres' and state = 'active'
           and backend_type = 'client backend' and pid <> pg_backend_pid()) as trabajando;
```

**Debes ver**, dos veces seguidas con 30 segundos en medio: `esperando` y `trabajando` en 0, y la misma `ultima`. Si no, puede haber una
migración viva: espérala o cancélala como arriba. `ultima` dice por dónde vas; si es `0317`, ya terminó: ve al 7.

**Si falla**, las anteriores quedan aplicadas y la que falló no deja nada a medias. Después de la consulta de arriba, el mismo comando
sigue desde ahí:

| Mensaje | Qué se hace |
|---|---|
| `lock timeout`, `could not obtain lock`, `55P03`, `canceling statement`, `tuple concurrently updated` | Espera un minuto y repite |
| `0277: hay teléfonos verificados…` | Entró uno malo hace un momento: se corrige y se repite |
| Algo de la `0307` sobre permisos | Corre las consultas de [`deploy.md`](deploy.md) §0.2, decide y repite. Si nombra los «privilegios por defecto», ahí está la migración que los quita, y el único caso en que Jesús puede autorizar `--include-all` |
| Cualquier otro | **No edites ninguna migración.** Deja la web cerrada y pásale la salida a Claude. Negocios y motorizados siguen con lo de hoy, aunque con la base a medias eso no está probado |

---

### 7 · Comprobar la base
**Quién:** Jesús, en el SQL Editor. **Debes ver:** `true` en las filas 1 a 20. La 21 solo informa: puede salir `false` y estar todo bien.

```sql
-- ventana:post-semaforo
select n, que, dio, debe, dio is not distinct from debe as bien from (
  select 1, 'Última migración', (select max(version) from supabase_migrations.schema_migrations), '0317'
  union all select 2, 'Migraciones nuevas',
    (select count(*)::text from supabase_migrations.schema_migrations where version between '0272' and '0317'), '38'
  union all select 3, 'Funciones con una sola versión',
    (select count(*)::text from (select p.proname from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname in (
        'create_customer_order', 'create_courier_order', 'create_order_idempotently', 'search_catalog', 'get_tracking',
        'courier_service_status', 'cancel_expired_prepay_orders', 'delete_customer_account', 'customer_is_blocked',
        'customer_requires_prepayment', 'customer_contraentrega_decision', 'push_event_types', 'claim_push_event',
        'get_pending_review', 'create_order_review', 'current_customer_promo_free_delivery', 'advance_courier_order',
        'advance_order', 'confirm_delivery_payment', 'reject_delivery_payment_proof', 'register_delivery_payment_proof',
        'apply_order_transfer', 'driver_courier_step', 'create_manual_order_idempotently', 'register_push_device',
        'resolve_appeal', 'resolve_fraud_claim', 'register_appeal_refund',
        'retention_refund_open', 'retention_fraud_claim_due', 'drop_push_of_signed_out_accounts')
      group by p.proname having count(*) = 1) f), '31'
  union all select 4, 'Tablas nuevas con RLS',
    (select count(*)::text from pg_class where relnamespace = 'public'::regnamespace and relrowsecurity
        and relname in ('phone_assignments', 'phone_transfer_challenges', 'phone_restrictions',
                        'customer_security_notices', 'retention_storage_tombstones', 'migration_preimages')), '6'
  union all select 5, 'El navegador ya no escribe perfil, términos ni reportes (0276)',
    (has_any_column_privilege('authenticated', 'public.customer_profiles', 'INSERT, UPDATE')
      or has_any_column_privilege('authenticated', 'public.terms_acceptance', 'INSERT, UPDATE')
      or has_any_column_privilege('authenticated', 'public.reports', 'INSERT, UPDATE'))::text, 'false'
  union all select 6, 'Tablas que la 0307 no llegó a cerrar',
    (select count(*)::text from pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and not exists (select 1 from public.migration_preimages p
                         where p.migration = '0307' and p.item = format('relacl:public.%I', c.relname))), '0'
  union all select 7, 'Columnas nuevas',
    (select count(*)::text from information_schema.columns where table_schema = 'public'
        and (table_name, column_name) in (('menu_items', 'thumbnail_url'), ('menu_items', 'is_featured'),
          ('businesses', 'featured_title'), ('orders', 'client_platform'), ('domain_events', 'push_attempts'),
          ('domain_events', 'push_done_at'), ('domain_events', 'push_dead_at'),
          ('push_subscriptions', 'session_id'), ('push_devices', 'session_id'))), '9'
  union all select 8, 'Celulares verificados repetidos (0277)',
    (select count(*)::text from (select phone from public.customer_profiles where phone_verified_at is not null
        group by phone having count(*) > 1) d), '0'
  union all select 9, 'Reintento de avisos creado (0272)',
    (select count(*)::text from cron.job where jobname = 'retry-push-dispatch' and active), '1'
  union all select 10, 'Reintento de avisos apagado',
    (select (not (value ? 'since'))::text from public.app_settings where key = 'push_retry'), 'true'
  union all select 11, 'Plazo de avisos en 900 s',
    (select (lease = interval '900 seconds')::text from public.push_retry_settings(false)), 'true'
  union all select 12, 'Hook de cuentas nuevas listo y cerrado (0279)',
    (has_function_privilege('supabase_auth_admin', 'auth_hooks.before_user_created(jsonb)', 'EXECUTE')
      and not has_function_privilege('anon', 'auth_hooks.before_user_created(jsonb)', 'EXECUTE'))::text, 'true'
  union all select 13, 'El cliente no cancela una entrega aceptada (0301)',
    (select bool_and(position('v_is_customer' in p.prosrc) > 0)::text from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = 'advance_courier_order'), 'true'
  union all select 14, 'Confirmar pago único: solo la API (0302)',
    (has_function_privilege('service_role', 'public.confirm_delivery_payment(uuid,uuid)', 'EXECUTE')
      and not has_function_privilege('authenticated', 'public.confirm_delivery_payment(uuid,uuid)', 'EXECUTE'))::text, 'true'
  union all select 15, 'Bloqueo por pago rechazado configurado (0304)',
    (select count(*)::text from public.app_settings where key = 'payment_block_window_hours'), '1'
  union all select 16, 'Minutos para validar (0305)',
    (select value ->> 'validationMinutes' from public.app_settings where key = 'timers'), '8'
  union all select 17, 'Traslado de celular (0293)',
    (select value::text from public.app_settings where key = 'phone_transfer_enabled'), 'false'
  union all select 18, 'Promo de envío gratis apagada (0295)',
    (select coalesce(bool_or((value ->> 'active')::boolean), false)::text
       from public.app_settings where key = 'promo_free_delivery'), 'false'
  union all select 19, 'Saldos de negocios atrasados (0308)',
    (select count(*)::text from public.businesses b
      where b.balance_due is distinct from coalesce((select sum(c.amount) from public.business_charges c
             where c.business_id = b.id and c.status = 'pending'), 0)), '0'
  union all select 20, 'Plazos de retención válidos (0284 a 0286)',
    (select (bool_and(public.retention_cutoff(k) is not null) and public.retention_cash_cutoff() is not null)::text
       from unnest(array['customerIncidentsMonths', 'reportsMonths', 'phoneRestrictionsMonths', 'storeEventsMonths',
         'pushDeliveryLogMonths', 'adminAlertsMonths', 'strikesMonths', 'addressDirectoryMonths',
         'phoneAssignmentsMonths']) k), 'true'
  union all select 21, 'Informa: registros que la purga tocaría hoy, como mucho',
    ((select count(*) from public.customer_incidents x where x.reviewed_at is not null
        and greatest(x.created_at, x.reviewed_at) < public.retention_cutoff('customerIncidentsMonths'))
     + (select count(*) from public.reports r where public.retention_report_due(r, public.retention_cutoff('reportsMonths')))
     + (select count(*) from public.store_events where created_at < public.retention_cutoff('storeEventsMonths'))
     + (select count(*) from public.push_delivery_log where "at" < public.retention_cutoff('pushDeliveryLogMonths'))
     + (select count(*) from public.admin_alerts where resolved_at < public.retention_cutoff('adminAlertsMonths'))
     + (select count(*) from public.fraud_coverage_claims c where public.retention_fraud_claim_due(c, public.retention_cash_cutoff()))
     + (select count(*) from public.cash_settlements where greatest(created_at, disputed_at, confirmed_at, resolved_at) < public.retention_cash_cutoff())
     + (select count(*) from public.customer_strikes where created_at < public.retention_cutoff('strikesMonths'))
     + (select count(*) from public.address_directory
         where greatest(last_used_at, updated_at, created_at) < public.retention_cutoff('addressDirectoryMonths'))
     + (select count(*) from public.phone_assignments where ended_at < public.retention_cutoff('phoneAssignmentsMonths')))::text, '0'
) t(n, que, dio, debe) order by n;
```

**Si una fila de la 1 a la 20 sale `false`:** no sigas y no reviertas. Se corrige con una migración nueva, con Claude y Codex. Una excepción:
si es la 11, repara en el acto con
`update public.app_settings set value = jsonb_set(value, '{leaseSeconds}', '900'::jsonb), updated_at = now() where key = 'push_retry';`.

**La fila 21 cuenta los datos viejos que la purga podría borrar:**

| Sale | Qué es |
|---|---|
| `0`, con la 20 en `true` | Nada que borrar. Sigue |
| Un número mayor que 0, en `false`, con la 20 en `true` | **No es un fallo.** Hay datos viejos. Apunta el número y sigue: hace más importante la pausa del paso 11 |
| Vacía, o cualquier número (también `0`) con la 20 en `false` | **Es un fallo:** los plazos están mal y la cuenta no vale. No sigas |
| La consulta entera da error | **Es un fallo:** falta algo de la base. No sigas y pásale el error a Claude |

### 8 · Avisos: función nueva y reintento
**Quién:** Jesús. **Enseguida del 7:** hasta entonces, a un cliente cuyo pedido venció le llega «No llegó el pago a tiempo» aunque
el motivo sea otro.

```bash
supabase functions deploy send-push --project-ref zpnipajgwfthxhdtzhly
supabase functions list --project-ref zpnipajgwfthxhdtzhly
```

**Debes ver:** `send-push` con versión nueva y la hora de ahora. Después, dos llamadas que no avisan a nadie (`<ANON>` es la clave
pública anónima):

```bash
curl -s -X POST https://zpnipajgwfthxhdtzhly.supabase.co/functions/v1/send-push -H "Authorization: Bearer <ANON>" -H "Content-Type: application/json" -d '{}'
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://zpnipajgwfthxhdtzhly.supabase.co/functions/v1/send-push -H "Authorization: Bearer <ANON>" -H "Content-Type: application/json" -d '{"event_id":"00000000-0000-4000-8000-000000000000"}'
```

**Debes ver:** `event_id invalido` y `409`. Un `500` con `config` es que falta un secreto (A5). Sin FCM verás en los registros
`native_push_disabled` con `fcm`: apunta «Android sin avisos» y sigue.

**Espera al menos 1 minuto** desde el despliegue, para que se apague la versión vieja. Entonces enciende el reintento:

```sql
-- ventana:since
update public.app_settings
   set value = jsonb_set(value, '{since}', to_jsonb(to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))),
       updated_at = now()
 where key = 'push_retry';
select value, (select ok from public.push_retry_settings(true)) as encendido from public.app_settings where key = 'push_retry';
```

**Debes ver:** `since` con la hora de ahora (en UTC, 5 horas más que Lima), `leaseSeconds` en 900 y `encendido` en `true`.

**Si los avisos fallan o se repiten:** apaga el reintento y deja el plazo en 900. **No borres `push_claim_since`**: cortaría todos los
avisos.
`update public.app_settings set value = jsonb_set(value - 'since', '{leaseSeconds}', '900'::jsonb), updated_at = now() where key = 'push_retry';`

### 9 · Un recordatorio para dentro de 16 minutos
**Quién:** Claude avisa; Jesús ejecuta. Sigue con el paso 10 mientras tanto. Pasados 16 minutos del `since`:

```sql
-- ventana:lease-180
update public.app_settings set value = jsonb_set(value, '{leaseSeconds}', '180'::jsonb), updated_at = now()
 where key = 'push_retry' and now() > (value ->> 'since')::timestamptz + interval '16 minutes';
select value -> 'leaseSeconds' as plazo from public.app_settings where key = 'push_retry';
```

**Debes ver:** `180`. Si sigue en `900`, aún no pasaron los 16 minutos: repítelo luego.

### 10 · Construir las cinco apps
**Quién:** Jesús. Va después de la base a propósito: Inngest se sincroniza solo con cada despliegue
([documentación](https://www.inngest.com/docs/deploy/vercel)) y la API nueva no puede correr contra la base vieja.

```bash
pnpm check:deploy                       # OK — el remoto tiene aplicadas…
git fetch origin && git rev-parse origin/main   # a0ef7091…
git push origin <FIRMADO>:main
```

**Ten abierto Inngest desde ya.** La API nueva trae `apply-data-retention-cron`, que **borra datos viejos cada día a las 4:45**. Puede
aparecer sola en cuanto termine de construirse, sin que la promuevas. En ese momento: ábrela y **All actions → Pause**
([documentación](https://www.inngest.com/docs/guides/pause-functions)). **Debes ver:** `Paused`, con captura. Si no aparece, lo harás en el 11.

**Debes ver también:** cinco despliegues de `main` en Vercel, con el commit `<FIRMADO>`, en **Ready** y **Staged**. Ningún dominio `tindivo.com` cambió.
No abras ni compartas las direcciones `….vercel.app` (A4). **Espera:** lo que apuntaste en A7.

| Si… | Qué se hace |
|---|---|
| `check:deploy` no da `OK` | Para. No subas nada |
| `origin/main` no es `a0ef7091` | Para. Alguien subió algo y `<FIRMADO>` no lo tiene |
| GitHub rechaza el push a `main` | Une la rama `ventana/0317` desde un PR con **«Create a merge commit»**, nunca *squash* ni *rebase* (el commit `b87e5aa1` tiene que seguir existiendo, `deploy.md` §3.1). Comprueba que `git diff --stat <FIRMADO> origin/main` sale vacío |
| Una construcción falla | La web sigue cerrada y lo demás igual. Si faltaba una variable: ponla y «Redeploy» de ese despliegue. Si es el código: para |
| Alguna salió **Current** sin promoverla | El interruptor de A4 estaba encendido. Si fue el **panel** (`tindivo-negocios`): *Instant Rollback* ya mismo. Si fue otra: sigue el orden desde donde estés, sin saltarte las llamadas |

### 11 · API
**Quién:** Jesús. Proyecto `tindivo-api` → Deployments → el **Staged** de `<FIRMADO>` → **⋯ → Promote**. Promover un *Staged* no
vuelve a construir. No promuevas una vista previa: esa sí reconstruye.

**Debes ver**, después de que diga **Current**:

```bash
curl -s https://apiv2.tindivo.com/api/v1/health        # "status":"ok"
curl -s -o /dev/null -w "%{http_code}\n" https://apiv2.tindivo.com/api/v1/config                    # 200
curl -s -o /dev/null -w "%{http_code}\n" -X PUT https://apiv2.tindivo.com/api/v1/customer/profile   # 401 (la vieja da 405)
```

Pide a un negocio que abra su panel (todavía el viejo) y cree un pedido manual de verdad cuando le toque: tiene que entrar.

**Inngest, en este mismo paso:** sincroniza `https://apiv2.tindivo.com/api/inngest` y mira `apply-data-retention-cron`. Si acaba de aparecer,
**All actions → Pause**. Si ya la habías pausado, comprueba que la sincronización no la encendió. **Debes ver:** `Paused`, con captura. Las demás
siguen activas. **No pases al 12 sin eso**, y no te vayas a dormir sin mirarlo otra vez.

**Si la API falla:** ⋯ → **Instant Rollback** a la de antes. Es válido **solo hasta aquí**: la API de hoy atiende al panel y a los
motorizados con la base nueva (comprobado en local). La web del cliente sigue cerrada.
**Si no puedes pausar la función:** mira la fila 21 del paso 7. Si dio `0`, esta noche no tiene nada que borrar y hay tiempo de pedir ayuda a Inngest.
Si no dio `0`, vuelve la API atrás **ahora**, sincroniza Inngest de nuevo y comprueba que la función desapareció.

### 12 · Motorizados
**Quién:** Jesús. Lo mismo en `tindivo-motorizados`: **Staged** de `<FIRMADO>` → **Promote** → **Current**.
**Debes ver:** `https://motorizados.tindivo.com` abre y entra. **Si falla:** se corrige con una versión nueva. No vuelvas a la de
antes sin leer `deploy.md` §3.1: la vieja no ve las entregas cobradas sin señal que guardó la nueva.

### 13 · Llamar a cada motorizado
**Quién:** Jesús, por teléfono, uno por uno, con la lista de A9. **Este paso evita cobrar dos veces.**

Primero corre otra vez `ventana:motorizados` (A9): la lista de hoy manda, no la de ayer. **Mientras quede alguien sin recargar, que nadie
pulse «Activar» ni cree un motorizado o un negocio en el admin:** eso le devuelve los locales a quien se los quitaste.

> «Abre Tindivo con señal y espera un minuto. ¿Te sale algún aviso? Léemelo. Ahora **cierra la app del todo**: quítala de las apps
> recientes, y si la usas en el navegador, cierra todas sus pestañas. Ábrela otra vez. ¿Qué hiciste y qué ves?»

| Te dice | Vale |
|---|---|
| «La quité de las recientes, la abrí y cargó desde cero. Veo mi nombre arriba» | **Sí.** Márcalo: **recargó** |
| «Me pide entrar» | Sí, cuando entre y vea su nombre |
| Solo «dice Fuera de horario» o «está igual» | **No prueba nada:** sale en la app vieja y en la nueva. Pregúntale si la quitó de las recientes |
| «Ya la tenía abierta», «la minimicé» o «luego lo hago» | **No.** Repite la llamada paso a paso |

| Aviso que lee | Qué haces |
|---|---|
| «Sin conexión. Reintentando…», con o sin acciones en cola | Que busque señal y espere a que se quite. Que no borre la app ni sus datos: ahí está lo que falta enviar |
| «avisos apagados» | Que las encienda en Perfil → Notificaciones. No frena la ventana |
| «Hay una acción guardada de una versión anterior de la app…» | Ya tiene la app nueva. Que espere un minuto con señal y mire sus pedidos. Si no se va, avisa a Claude |
| «Tu entrega de #… aún no se confirma…» | Que espere con señal y **no cobre otra vez** |
| «Tu entrega de #… no se registró…» o «No sabemos si…» | **Que no cobre otra vez.** Apunta el código y mira ese pedido en el admin con Claude antes de que toque nada |
| Cualquier otro | Apúntalo tal cual y pregunta a Claude antes de marcarlo |

**Si uno no contesta** en dos llamadas, déjalo sin locales; no esperes por él:

1. Mira en la lista que tenga **0 pedidos abiertos**. Si tiene uno, espera a que lo termine.
2. **Apunta sus locales.** En el admin → **Motorizados** → su tarjeta → **Locales (N)**: desmárcalos todos y guarda.
   **Debes ver:** `Locales (0)` y «No verá ningún pedido».
3. Mándale un mensaje: «Tienes la app en pausa. Llámame antes de salir».
4. Cuando llame: primero cierra la app del todo y la abre; **después** le devuelves sus locales.

Sin locales, el servidor no le deja tomar pedidos ni con la app vieja, y sin pedido no hay cobro. **No sirven «Pausar» ni cerrarle la
sesión:** con la app vieja abierta podría tomar pedidos igual.

**Al terminar, corre `ventana:motorizados` otra vez. Debes ver:** solo motorizados que **recargaron**. Si sale otro, alguien le devolvió
los locales: quítaselos o llámalo. Con eso pasas al 14.

**Si paras aquí, sin haber promovido el panel nuevo (14): devuélveles hoy mismo los locales a todos**, con lo que
apuntaste, o esta noche no reparten. No hay riesgo: el panel viejo no puede confirmar pagos por adelantado. Cuando sigas, este paso se repite entero.

### 14 · Panel de negocios
**Quién:** Jesús. `tindivo-negocios` → **Promote** → **Current**. Luego **llama a cada negocio**:

> «Recarga **todas** las pestañas de Tindivo, en todas las computadoras y tablets. ¿Tienes algún pedido manual a medio crear?
> Revísalo en la lista antes de volver a mandarlo.»

**Debes ver:** `https://negocios.tindivo.com` abre con sesión y carga la lista de pedidos. **Si falla:** versión nueva, no la vieja: la vieja
duplica los pedidos manuales que quedaron sin confirmar. Si un negocio no contesta, sigue y vuelve a llamarlo: una
pestaña vieja funciona, pero no ve lo nuevo (DA-34).

### 15 · Admin y web del cliente
**Quién:** Jesús. `tindivo-admin` → **Promote**. Después `tindivo-customer` → **Promote**.
**Debes ver:** el admin abre; los dos en **Current**. La web del cliente **sigue cerrada** por la regla: es lo correcto. Puedes mirarla en la
dirección propia de su despliegue; ahí no se puede entrar con Google.

### 16 · Cuentas nuevas solo con Google
**Quién:** Jesús, en Supabase. Va ahora: la web vieja ya no se sirve y todavía no entró nadie.

1. **Authentication → Hooks → Before User Created → Postgres**, esquema `auth_hooks`, función `before_user_created` → activar.
2. Prueba con un correo tuyo que no exista en Tindivo:

   ```bash
   curl -s -X POST https://zpnipajgwfthxhdtzhly.supabase.co/auth/v1/signup -H "apikey: <ANON>" -H "Content-Type: application/json" -d '{"email":"<correo-nuevo-tuyo>","password":"<una-clave-larga>"}'
   ```

   **Debes ver:** «Las cuentas nuevas de Tindivo se crean con Google.» **Si la crea:** el hook no quedó activo. No abras la web;
   borra esa cuenta en Authentication → Users y repite el punto 1.
3. **Authentication → Sign In / Providers → Google**: encendido, con el cliente web de producción
   ([`deploy.md`](deploy.md) §2.1). Si estaba apagado, enciéndelo **ahora**, no antes del hook.

**Si nadie puede crear cuentas con Google:** apaga el hook, no toques la función, y avisa.

### 17 · Abrir la web del cliente
**Quién:** Jesús. Regla `ventana`: `Deny` por `Log` → **Publish**. **Debes ver:** `www.tindivo.com` abre desde tu teléfono con datos, y entras con
Google. **Si se ve la web vieja:** cierra y abre el navegador. **Si está rota:** regla de vuelta en `Deny` y se corrige. **No** vuelvas a la web
vieja: con la base nueva no sirve.

### 18 · Lo que se puede probar de mañana
**Quién:** Jesús, un negocio y un motorizado al teléfono. Con los restaurantes cerrados **no se puede pedir por la web**, y el motorizado no puede
ponerse disponible: es lo normal, no un fallo.

- [ ] **Alta:** con la cuenta de Google nueva y **el número que no está en Tindivo** (A9): pon un nombre, verifica el celular y acepta los
  Términos. Cambia el nombre y recarga: sigue cambiado. **Si dice que el número ya está en otra cuenta, no es un fallo:** usa otro.
- [ ] **Carta:** abre dos restaurantes, mete platos en la bolsa. La bolsa dice «El restaurante está cerrado ahora.» y no deja pedir.
- [ ] **Panel:** el negocio entra, ve su historial y su saldo de ayer.
- [ ] **Motorizado:** entra, ve su historial y su estado, «Fuera de horario».
- [ ] **Admin:** abre un pedido de ayer, un negocio y la lista de motorizados.
- [ ] **Tindivo Entregas:** abre su pantalla. Solo se puede pedir dentro del horario de la fila 14 (A8): normalmente, de noche.

**Si algo falla** (y no es el número): la web vuelve a `Deny` y se corrige con una versión nueva. Tienes hasta las 18:00.

### 19 · Cierre de la mañana
**Quién:** Jesús y Claude. Todo esto en verde:

- [ ] Plazo de avisos en `180` (paso 9) y `apply-data-retention-cron` en `Paused`.
- [ ] `ventana:motorizados` otra vez: solo salen los que **recargaron**.
- [ ] `apagar` firmado y listo en `tindivo-v2-apagar`.
- [ ] Supabase → Authentication → Sessions sigue en `0`, `0` y apagada. Se queda así siempre.
- [ ] Supabase → Advisors: nada nuevo de seguridad.
- [ ] **«Auto-assign Custom Production Domains» encendido** otra vez en los cinco proyectos. Si usaste *Instant Rollback* y luego
  promoviste, Vercel pudo cambiar ese interruptor solo: míralo uno por uno
  ([documentación](https://vercel.com/docs/instant-rollback)).

La ventana **no está terminada**: falta el reparto.

### 20 · Desde las 18:00, los primeros pedidos reales
**Quién:** Jesús como cliente, con el negocio y el motorizado de A9; Claude mirando. La web lleva abierta desde la mañana: **puede pedir
otro antes que tú.** No pasa nada: sigue ese pedido con la misma lista y haz el tuyo igual. Es dinero real: no se inventan pedidos ni
se cancelan de prueba.

- [ ] A las 17:45, `ventana:motorizados`: solo salen los que recargaron.
- [ ] El negocio confirma que hoy atiende. El motorizado se pone disponible.
- [ ] En el primer pedido por tomar, cada motorizado disponible y con cupo lee «**Desliza → para tomar**». Si no lo ve, puede tener la app
  vieja: que no lo tome, que cierre la app del todo y la abra.
- [ ] **Pide** algo barato con entrega, pago en efectivo. El total de la web es el mismo que ve el negocio.
- [ ] **El panel suena** y el negocio lo acepta. Te llega el aviso.
- [ ] **El motorizado** lo toma, lo recoge y lo entrega. Te llega un aviso en cada paso y ninguno repetido.
- [ ] En el admin, el pedido queda **entregado** y el saldo del negocio sube solo lo que toca.
- [ ] **Segundo pedido, si tu cuenta puede pagar con Yape o Plin al recibir:** págalo por adelantado, el negocio pulsa «Ya me llegó el
  pago» → «Confirmar ingreso», y el motorizado ve «**El restaurante ya confirmó el pago. No cobres nada.**». Es la prueba de lo que protege el 13.

Después, en el SQL Editor:

```sql
-- ventana:avisos
select count(*) filter (where push_done_at is not null) as terminados,
       count(*) filter (where push_dead_at is not null) as perdidos,
       count(*) filter (where push_done_at is null and push_dead_at is null
                          and occurred_at <= now() - interval '3 minutes') as atascados
  from public.domain_events
 where occurred_at >= (select (value ->> 'since')::timestamptz from public.app_settings where key = 'push_retry')
   and event_type = any (public.push_event_types());
```

**Debes ver:** `terminados` 1 o más, `perdidos` 0 y `atascados` 0.

**Poner `Deny` no basta.** Quien ya tenía la web abierta puede seguir pidiendo, y nadie atiende lo ya pedido. Si cierras de noche: corre
`ventana:pedidos-web` (paso 3), **llama a cada cliente** que salga y dile si su pedido va o no; lo decides con el negocio, que antes mira si
ya le pagaron. Repítela cada 5 minutos hasta que salga vacía dos veces, y luego cada media hora hasta las 23:00.

| Si falla… | En el momento | Después |
|---|---|---|
| No se puede pedir, o el panel no lo recibe | `Deny` y llamar a los clientes, como arriba. Los negocios toman pedidos por teléfono y los crean en su panel | Versión nueva |
| El motorizado no puede tomar, recoger o entregar | Lo mismo. Los pedidos en marcha los termina hablando con el negocio por teléfono; apunta código, monto y forma de pago | Versión nueva; luego se registran |
| Los avisos no llegan o se repiten | Apaga el reintento (paso 8, «Si los avisos fallan»). Negocio y motorizado miran la app; la venta sigue | Se investiga al día siguiente |
| Al motorizado le pide cobrar un pago ya confirmado | **Que no cobre.** Que cierre la app y la abra. Llama a los negocios: que nadie pulse «Ya me llegó el pago» | Si con la app recién abierta le sigue pasando, usa el freno |
| El dinero o el saldo no cuadran | No toques nada. Apunta el pedido | Lo decide Jesús |

**El freno (`apagar`).** Solo impide confirmar pagos **nuevos**. Los que ya se confirmaron siguen en la calle, y a esos también les pueden
cobrar otra vez: hay que llamar. En este orden:

1. **Llama a los negocios:** «No confirmes ningún pago hasta que te avise».
2. **Pagos ya confirmados y sin entregar.** Es la Lista 1, la de abajo. **Llama a cada motorizado**: «Ese pedido ya está pagado. **No cobres.** Al entregar,
   registra Yape, sin enseñar el QR». Si todavía no tiene motorizado, díselo al negocio y llama en cuanto alguien lo tome.
   **Si no contesta, llama al cliente:** «Ya está pagado, no pagues otra vez». **Si cambió el motorizado, llama también al nuevo.**
   Apunta a quién llamaste en cada pedido. Corre esto:

```sql
-- ventana:ya-confirmados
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

3. **Pagos sin confirmar.** Es la Lista 2 y está en «Quien ya transfirió», de
   [`revertir-la-version-final.md`](revertir-la-version-final.md): sigue lo que dice ahí, sin esperar al negocio que no conteste.
4. **Apaga:**

```bash
cd "/d/Tinkuy Creativo/Proyectos/Tindivo/Code/tindivo-v2-apagar"
supabase db push --linked --dry-run   # solo la 0318
supabase db push --linked
```

   **Si la lista trae otra cosa que la `0318`:** no la apliques. **Debes ver:** `Finished`, y `false` en la consulta
   `ventana:permiso-de-confirmar`, que está más abajo.
5. **En el acto, corre otra vez las dos listas** y llama por los que no estaban **y por los que cambiaron de motorizado**: alguien pudo
   confirmar o traspasar mientras llamabas. Repítelas cada 5 minutos: la Lista 1, hasta que salga vacía; **la Lista 2, hasta que se vuelva a
   encender**, también para los pedidos que entren después de apagar.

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

Al día siguiente, la rama `ventana/apagar` se une a `main` **tal como quedó la base**: si sigue apagado, solo con la `0318`; si ya se encendió,
con las dos. Nunca con un archivo armado y sin aplicar: el próximo `supabase db push` lo aplicaría sin que nadie lo decidiera. Tampoco se
deja sin unir: ese push se negaría.

Con el primer pedido entregado y cobrado bien, **la ventana está terminada**.

## Si se hace tarde o hay que parar

A las 17:00, cierra en el último paso completo. Con la web cerrada de noche se pierden pedidos, pero no dinero ni datos. No aceleres las
llamadas por abrirla.

**Si paraste después del paso 10, antes de irte:** Inngest → `apply-data-retention-cron` en `Paused`, o que no exista. Mírala otra vez a última
hora: puede aparecer sola. Si está activa a las 4:45, borra.

| Paraste después del… | Qué funciona | Al día siguiente |
|---|---|---|
| 1 a 5 | Todo lo de hoy, después de deshacer las tres cosas del paso 5 | Empieza de nuevo |
| 6 o 7 | Panel y motorizados de hoy. Web cerrada. Haz al menos el paso 8 | Paso 8 o 10 |
| 8 o 9 | Panel y motorizados de hoy. Web cerrada | Paso 10 |
| 10 a 12 | Panel y motorizados. Web cerrada. **Purga en `Paused`** | El paso siguiente |
| 13, a medias o completo, sin promover el panel nuevo | Panel viejo y motorizados. Web cerrada. **Devuelve los locales a todos hoy** (paso 13). **Purga en `Paused`** | El 13 entero, otra vez |
| 14, también a medias | Todo menos la web. Quien no recargó **sigue sin locales**. **Purga en `Paused`** | Paso 15 |
| 15 o 16 | Todo menos la web. Quien no recargó **sigue sin locales**. **Purga en `Paused`** | Termina el 16 y abre: queda poco |

## Después

| Cuándo | Quién | Qué | Debes ver |
|---|---|---|---|
| Esa noche, 18:00–23:00 | Jesús y Claude | El paso 20 y, después, panel, avisos y pedidos en vivo | Avisos que llegan una vez; ningún `PushDeliveryFailed` |
| Mañana, después de las 5:00 | Jesús | Inngest → `apply-data-retention-cron` | `Paused` y **ninguna** corrida. La documentación de Inngest no dice si la pausa frena también un horario: por eso se mira. Si corrió, cancélala y avisa a Claude: lo borrado solo está en la copia |
| Cuando llame un motorizado sin locales | Jesús | El paso 13: cierra, abre y **después** le devuelves sus locales | Nadie «Sin locales» por olvido |
| Al terminar | Jesús | Borrar la regla `ventana` o dejarla en `Log` | La web abre |
| Dos días | Jesús y Claude | Errores de la API, pedidos por plataforma, reclamos de cobro | Nada raro |
| Al final | Jesús | **App Android** ([`publicar-apps-nativas.md`](publicar-apps-nativas.md)) | Ver abajo |

**La app Android va la última**, con la web y la API ya estables. Antes: `FCM_SERVICE_ACCOUNT_JSON` puesto, un aviso real recibido en un
teléfono y un pedido completo desde la pista interna. La app nueva **no funciona** con la API de hoy, y una app instalada no se puede retirar:
desde que se publique, la API no baja nunca.

**Encender la purga de datos viejos es otra operación**, con su propio plan y firma. No es parte de esta ventana.

## Qué se puede deshacer y qué no

**Después del paso 6 se arregla hacia adelante.** Volver a la web o a la API de hoy no es una salida: la web de hoy no sirve con la base nueva, y
las webs y la app nuevas no sirven con la API de hoy.

| Qué | ¿Vuelve? |
|---|---|
| `0273` a `0278`, `0282` a `0287`, `0291`, `0293`, `0301` | **No hay archivo para revertirlas.** Se corrigen con una migración nueva |
| Celulares desverificados por repetidos (`0277`) | La marca de verificado no vuelve sola: cada cliente verifica otra vez. Qué celulares eran y desde cuándo sí queda en la base, en `phone_assignments`, con el motivo `duplicate_cleared` |
| Comentarios borrados (`0284`) y si el traslado estaba encendido (`0293`) | Los comentarios solo están en la copia de A3. Lo del traslado, también en el número 3 que apuntaste en A8 |
| `0272`, `0279`, `0280`, `0281`, `0290`, `0292`, `0295` | Hay archivo, pero no se usa en la ventana. El de la `0272` perdería avisos; el de la `0279` exige apagar antes el hook |
| `0302` a `0310` (el pago único) | Sí, con [`revertir-la-version-final.md`](revertir-la-version-final.md) y fuera del horario de pedidos |
| `0311` a `0313` | Se quedan: la API nueva las necesita |
| `0314`, `0315`, `0316`, `0317` | Se quedan: sin ellas la purga borra evidencia de dinero abierto, también la de una cuenta borrada, y un teléfono perdido puede seguir recibiendo avisos, y un pedido puede nacer con un total que el cliente no confirmó. Hay archivo, pero no hace falta para revertir nada |
| Vercel | Hasta el paso 11, la API. Después, solo versiones nuevas |
| El hook de Google, el reintento de avisos, la regla del Firewall | Sí, se apagan en el acto |

## Lo que esta guía no ha podido comprobar

- **`supabase db push`, nunca.** El revisor de esta guía repitió el ensayo el 2026-12-27 sobre `570348c3`, ya con el candado de la `0304`:
  34 migraciones en 2,5 s, en una base local, con `migration up` y **datos inventados** (cinco cargos). No prueba el volumen, los datos
  reales ni la conexión de producción. La `0314`, la `0315`, la `0316` y la `0317` son
  posteriores: se repite con las 38 antes de la ventana, y siempre que `<FIRMADO>` cambie alguna.
- Las consultas se ejecutaron en la base local; contra producción, ninguna.
- **Que la copia de producción se pueda restaurar.** Se ensayó con copias de la base local y datos inventados
  ([`copia-de-produccion.md`](copia-de-produccion.md) §7). Con una copia real, nunca: es la casilla de A1.
- Apagar y volver a encender, sin revertir, se ensayó el 2026-12-28 en la base local, con `migration up`: el permiso pasó de `true` a
  `false` y a `true`, y las funciones, los permisos, los ajustes y los saldos quedaron como al empezar. No con `db push`.
- Que cerrar la terminal no detiene una migración, y que `pg_cancel_backend` sí, se comprobó con una tabla bloqueada en la base local, no con
  `db push` contra producción.
- Que la regla del Firewall con cuatro condiciones deje el seguimiento utilizable: se comprueba en A6.
- Qué app tiene abierta cada motorizado: antes del primer pedido por tomar, nada en su pantalla lo distingue. Depende de tu llamada.
- Si Inngest sincroniza la API en cuanto se construye o solo al promoverla: su documentación no lo dice. Por eso se mira en el 10 y en el 11.
- Los nombres de los botones de Vercel, Supabase e Inngest se leyeron en su documentación o en guías anteriores, no en tu
  cuenta. Tampoco se sabe tu plan de Vercel: en Hobby, *Instant Rollback* solo vuelve a la versión inmediatamente anterior.
- La convivencia de la API de hoy con la base nueva se comprobó en local (llamadas a la base y permisos), no con las apps de `main` en un teléfono.
