-- Rollback de 0307: `anon` y `authenticated` vuelven a tener, relación por relación, la escritura directa
-- (INSERT, UPDATE, DELETE y TRUNCATE) que tenían antes de la 0307, y los privilegios por defecto de `postgres`
-- para tablas en `public` vuelven a ser los de antes. Todo sale de la preimagen que la 0307 guardó en
-- `public.migration_preimages` al aplicarse; no hay ninguna lista fija.
--
--   · Sin preimagen de la 0307, se niega (EXCEPTION): no se sabe qué había.
--   · Solo toca lo que la 0307 cambió: esos cuatro privilegios de `anon` y `authenticated`. Lo demás del
--     ACL (SELECT, otros roles) no se mira.
--   · Solo repone lo que sigue como la 0307 lo dejó (`relacl_after:`). Si alguien cambió después esos cuatro
--     privilegios en una tabla, o en los privilegios por defecto, se conserva lo que haya, con un NOTICE
--     (CAX-A2-003). Un permiso de escritura por columna cuenta como cambio: la 0307 no dejó ninguno, y el REVOKE de aquí
--     lo borraría.
--   · Antes de leer cada permiso lo toma hasta el final: vuelve a dar al dueño el SELECT que ya tiene, que no
--     cambia nada pero escribe esa fila del catálogo (un GRANT no bloquea la tabla), y hace lo mismo con cada
--     columna. Lo que otra sesión confirmó antes se ve y se conserva; si lo está cambiando en ese momento, espera 10 s como mucho y después falla
--     todo, sin cambiar nada («lock timeout» o «tuple concurrently updated»): se repite.
--   · Una relación de la preimagen que ya no existe se salta con un NOTICE. Una tabla creada después de la
--     0307 no está en la preimagen y no se toca: nació cerrada y así se queda.
--   · Al terminar borra sus filas de preimagen; la tabla `migration_preimages` es de la 0304 y se queda.
--
-- Reabre CAX-001: con un JWT de admin se puede volver a escribir `orders`, `businesses`, `business_charges`
-- (que su RLS sigue negando), `users`, `user_roles`, `drivers`, `app_settings` y `business_payment_qrs` sin
-- pasar por la API. No hay datos que migrar.

-- Los permisos de escritura de anon y authenticated en un ACL, en un orden fijo para compararlos.
CREATE OR REPLACE FUNCTION pg_temp.escritura_0307(p_acl aclitem[]) RETURNS text[]
  LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(array_agg(a.grantee::regrole::text || ':' || a.privilege_type || ':' || a.is_grantable
                            ORDER BY a.grantee, a.privilege_type), '{}')
    FROM pg_catalog.aclexplode(p_acl) a
   WHERE a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
     AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');
$$;

-- La misma función que usa la 0307 para tomar las columnas.
create or replace function pg_temp.tomar_columnas_0307(p_rel oid) returns void
  language plpgsql set search_path = ''
as $$
declare
  v_rel    text := p_rel::regclass::text;
  v_dueno  regrole;
  v_antes  jsonb;
  v_todas  text;
  v_quitar text;
begin
  select c.relowner::regrole into v_dueno from pg_catalog.pg_class c where c.oid = p_rel;
  -- En una tabla de otro dueño el REVOKE no quita nada, así que no hay nada que perder.
  if not pg_catalog.pg_has_role(current_user, v_dueno, 'USAGE') then
    return;
  end if;

  select jsonb_object_agg(a.attnum, jsonb_build_array(a.attname, a.attacl::text[])),
         string_agg(format('%I', a.attname), ', '),
         string_agg(format('%I', a.attname), ', ') filter (where not exists (
           select 1 from pg_catalog.aclexplode(a.attacl) x where x.grantee = v_dueno and x.privilege_type = 'SELECT'))
    into v_antes, v_todas, v_quitar
    from pg_catalog.pg_attribute a where a.attrelid = p_rel and not a.attisdropped;
  if v_todas is null then
    return;
  end if;

  execute format('grant select (%s) on table %s to %s', v_todas, v_rel, v_dueno);
  if v_quitar is not null then
    execute format('revoke select (%s) on table %s from %s', v_quitar, v_rel, v_dueno);
  end if;

  -- Todas quedaron escritas por esta transacción, como la fila de su tabla, y con lo mismo que tenían.
  if exists (select 1 from pg_catalog.pg_attribute a
              where a.attrelid = p_rel and not a.attisdropped
                and a.xmin <> (select c.xmin from pg_catalog.pg_class c where c.oid = p_rel))
     or v_antes is distinct from (
       select jsonb_object_agg(a.attnum, jsonb_build_array(a.attname, a.attacl::text[]))
         from pg_catalog.pg_attribute a where a.attrelid = p_rel and not a.attisdropped) then
    raise exception '0307: cambiaron los permisos por columna de % mientras se tomaban. No se cambió nada: repítelo.', v_rel;
  end if;
end
$$;

DO $preimage$
DECLARE
  v_rel regclass;
  v_acl aclitem[];
  v_after aclitem[];
  v_now aclitem[];
  v_lock_timeout text := current_setting('lock_timeout');
  r record;
  g record;
BEGIN
  IF to_regclass('public.migration_preimages') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.migration_preimages
                     WHERE migration = '0307' AND item = 'default_acl_after:postgres:public:r') THEN
    RAISE EXCEPTION 'No se revierte la 0307: falta su preimagen en public.migration_preimages, así que no se sabe qué escritura tenían anon y authenticated antes.'
      USING HINT = 'La guarda la 0307 al aplicarse. Sin ella, restaura los privilegios a mano desde una medición de esa base.';
  END IF;

  PERFORM set_config('lock_timeout', '10s', true);
  FOR r IN SELECT p.item, p.value FROM public.migration_preimages p
            WHERE p.migration = '0307' AND p.item LIKE 'relacl:%' ORDER BY p.item LOOP
    v_rel := to_regclass(substr(r.item, length('relacl:') + 1));
    IF v_rel IS NULL THEN
      RAISE NOTICE 'Rollback 0307: % ya no existe; se salta.', substr(r.item, length('relacl:') + 1);
      CONTINUE;
    END IF;

    -- Se toma el permiso antes de leerlo. La lectura de abajo es otra sentencia: ya ve lo último confirmado.
    EXECUTE format('GRANT SELECT ON TABLE %s TO %s', v_rel,
                   (SELECT c.relowner::regrole FROM pg_catalog.pg_class c WHERE c.oid = v_rel));
    -- El GRANT va por nombre: si la renombraron justo antes, se tomó otra (CAX-A-005).
    IF to_regclass(substr(r.item, length('relacl:') + 1)) IS DISTINCT FROM v_rel THEN
      RAISE EXCEPTION 'Rollback 0307: % cambió mientras se revertía. No se cambió nada: repítelo.', substr(r.item, length('relacl:') + 1);
    END IF;

    PERFORM pg_temp.tomar_columnas_0307(v_rel);

    -- NULL en relacl = el ACL por defecto del dueño: ni anon ni authenticated tenían nada.
    SELECT array_agg(x)::aclitem[] INTO v_acl FROM jsonb_array_elements_text(r.value) x;

    -- Como la dejó la 0307, frente a como está: lo que no coincide lo cambió alguien después.
    SELECT array_agg(x)::aclitem[] INTO v_after
      FROM public.migration_preimages p, jsonb_array_elements_text(p.value) x
     WHERE p.migration = '0307' AND p.item = 'relacl_after:' || substr(r.item, length('relacl:') + 1);
    SELECT c.relacl INTO v_now FROM pg_catalog.pg_class c WHERE c.oid = v_rel;
    IF pg_temp.escritura_0307(v_now) IS DISTINCT FROM pg_temp.escritura_0307(v_after)
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                   WHERE a.attrelid = v_rel AND NOT a.attisdropped AND pg_temp.escritura_0307(a.attacl) <> '{}') THEN
      RAISE NOTICE 'Rollback 0307: los permisos de escritura de % cambiaron después; se conserva lo que hay.', v_rel;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM anon, authenticated', v_rel);
    FOR g IN SELECT a.grantee::regrole::text AS rol, a.privilege_type, a.is_grantable
               FROM aclexplode(v_acl) a
              WHERE a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
                AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') LOOP
      EXECUTE format('GRANT %s ON TABLE %s TO %I%s', g.privilege_type, v_rel, g.rol,
                     CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
    END LOOP;
  END LOOP;

  -- Privilegios por defecto de postgres para tablas en public, también tomados antes de leerlos.
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO postgres;
  SELECT array_agg(x)::aclitem[] INTO v_acl
    FROM public.migration_preimages p, jsonb_array_elements_text(p.value) x
   WHERE p.migration = '0307' AND p.item = 'default_acl:postgres:public:r';
  SELECT array_agg(x)::aclitem[] INTO v_after
    FROM public.migration_preimages p, jsonb_array_elements_text(p.value) x
   WHERE p.migration = '0307' AND p.item = 'default_acl_after:postgres:public:r';
  v_now := (SELECT d.defaclacl FROM pg_catalog.pg_default_acl d
             WHERE d.defaclrole = 'postgres'::regrole AND d.defaclnamespace = 'public'::regnamespace
               AND d.defaclobjtype = 'r');
  IF pg_temp.escritura_0307(v_now) IS DISTINCT FROM pg_temp.escritura_0307(v_after) THEN
    RAISE NOTICE 'Rollback 0307: los privilegios por defecto cambiaron después; se conserva lo que hay.';
    v_acl := v_now;
  END IF;

  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM anon, authenticated;
  FOR g IN SELECT a.grantee::regrole::text AS rol, a.privilege_type, a.is_grantable
             FROM aclexplode(v_acl) a
            WHERE a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
              AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT %s ON TABLES TO %I%s',
                   g.privilege_type, g.rol, CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;

  PERFORM set_config('lock_timeout', v_lock_timeout, true);
  DELETE FROM public.migration_preimages WHERE migration = '0307';
END
$preimage$;

DROP FUNCTION pg_temp.escritura_0307(aclitem[]);
DROP FUNCTION pg_temp.tomar_columnas_0307(oid);
