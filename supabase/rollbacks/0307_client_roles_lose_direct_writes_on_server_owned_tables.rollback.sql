-- Rollback de 0307: `anon` y `authenticated` vuelven a tener, relación por relación, la escritura directa
-- (INSERT, UPDATE, DELETE y TRUNCATE) que tenían antes de la 0307, y los privilegios por defecto de `postgres`
-- para tablas en `public` vuelven a ser los de antes. Todo sale de la preimagen que la 0307 guardó en
-- `public.migration_preimages` al aplicarse; no hay ninguna lista fija.
--
--   · Sin preimagen de la 0307, se niega (EXCEPTION): no se sabe qué había.
--   · Solo toca lo que la 0307 cambió: esos cuatro privilegios de `anon` y `authenticated`. Lo demás del
--     ACL (SELECT, otros roles) no se mira.
--   · Una relación de la preimagen que ya no existe se salta con un NOTICE. Una tabla creada después de la
--     0307 no está en la preimagen y no se toca: nació cerrada y así se queda.
--   · Al terminar borra sus filas de preimagen; la tabla `migration_preimages` es de la 0304 y se queda.
--
-- Reabre CAX-001: con un JWT de admin se puede volver a escribir `orders`, `businesses`, `business_charges`
-- (que su RLS sigue negando), `users`, `user_roles`, `drivers`, `app_settings` y `business_payment_qrs` sin
-- pasar por la API. No hay datos que migrar.

DO $preimage$
DECLARE
  v_rel regclass;
  v_acl aclitem[];
  r record;
  g record;
BEGIN
  IF to_regclass('public.migration_preimages') IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.migration_preimages WHERE migration = '0307') THEN
    RAISE EXCEPTION 'No se revierte la 0307: falta su preimagen en public.migration_preimages, así que no se sabe qué escritura tenían anon y authenticated antes.'
      USING HINT = 'La guarda la 0307 al aplicarse. Sin ella, restaura los privilegios a mano desde una medición de esa base.';
  END IF;

  FOR r IN SELECT p.item, p.value FROM public.migration_preimages p
            WHERE p.migration = '0307' AND p.item LIKE 'relacl:%' ORDER BY p.item LOOP
    v_rel := to_regclass(substr(r.item, length('relacl:') + 1));
    IF v_rel IS NULL THEN
      RAISE NOTICE 'Rollback 0307: % ya no existe; se salta.', substr(r.item, length('relacl:') + 1);
      CONTINUE;
    END IF;

    -- NULL en relacl = el ACL por defecto del dueño: ni anon ni authenticated tenían nada.
    SELECT array_agg(x)::aclitem[] INTO v_acl FROM jsonb_array_elements_text(r.value) x;

    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM anon, authenticated', v_rel);
    FOR g IN SELECT a.grantee::regrole::text AS rol, a.privilege_type, a.is_grantable
               FROM aclexplode(coalesce(v_acl, '{}'::aclitem[])) a
              WHERE a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
                AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') LOOP
      EXECUTE format('GRANT %s ON TABLE %s TO %I%s', g.privilege_type, v_rel, g.rol,
                     CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
    END LOOP;
  END LOOP;

  -- Privilegios por defecto de postgres para tablas en public.
  SELECT array_agg(x)::aclitem[] INTO v_acl
    FROM public.migration_preimages p, jsonb_array_elements_text(p.value) x
   WHERE p.migration = '0307' AND p.item = 'default_acl:postgres:public:r';

  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLES FROM anon, authenticated;
  FOR g IN SELECT a.grantee::regrole::text AS rol, a.privilege_type, a.is_grantable
             FROM aclexplode(coalesce(v_acl, '{}'::aclitem[])) a
            WHERE a.grantee IN ('anon'::regrole, 'authenticated'::regrole)
              AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE') LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT %s ON TABLES TO %I%s',
                   g.privilege_type, g.rol, CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;

  DELETE FROM public.migration_preimages WHERE migration = '0307';
END
$preimage$;
