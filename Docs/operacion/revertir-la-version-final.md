# Revertir y recuperar la versión final (migraciones 0302–0311)

> Verificado: 2026-12-23 · base local (Supabase CLI 2.109.1, `supabase-go`), con `scripts/version-final-recuperacion.mjs ensayar` ·
> **nunca se ha ejecutado contra un remoto**

Para cuando las migraciones `0302`–`0311` ya están en producción y hay que quitarlas, o volver a ponerlas después. Las
reglas del pago viven en `Docs/producto/pagos/capacidad.md`; aquí solo está el cómo.

**Quién:** cada `supabase db push` a producción lo corre Jesús, o quien Jesús autorice para ese push exacto. Es un
cambio de dinero: pasa antes por Codex (`Docs/operacion/codex-auditor.md`). **Cuándo:** fuera del horario de pedidos.
Los dos pasos esperan a lo que esté en curso y, mientras esperan, los pedidos nuevos hacen cola unos segundos.

## Por qué un solo archivo

La CLI aplica cada archivo de `supabase/migrations/` en su propia transacción y para en el primero que falla. Con las
diez migraciones sueltas, entre la `0302` y la `0306` el negocio ya podría confirmar un pago único y sus protecciones
todavía no estarían: la entrega lo volvería a cobrar y la cancelación no lo devolvería. Por eso se revierte con **una**
migración nueva y se recupera con **otra**: entra todo o no entra nada. Las migraciones ya aplicadas no se editan ni se
borran del historial (no se usa `migration repair`).

## Revertir

1. **Las apps, primero.** El panel de negocios vuelve a su versión anterior y después la API. Sin
   `create_manual_order_idempotently`, la API nueva no crea pedidos manuales (falla, no duplica).
2. **Cierra los pagos únicos confirmados que sigan vivos** (entrega o cancelación). Si queda alguno, la reversión se
   niega y dice cuáles. Solo lectura:

   ```sql
   select short_id, status from public.orders
    where payment_intent = 'pending_yape' and payment_verified_at is not null
      and status not in ('delivered', 'cancelled');
   ```

3. En una rama nueva, escribe la migración con el número siguiente al último y revísala:

   ```bash
   node scripts/version-final-recuperacion.mjs armar revertir 0312
   ```

4. Ensáyala en local (sección de abajo), pasa por Codex y aplícala con `supabase db push`.
5. Comprueba, solo lectura: `to_regprocedure('public.confirm_delivery_payment(uuid,uuid)')` da NULL.

**Si falla**, no cambió nada y no queda registrada. Con `lock timeout` o `could not obtain lock` (55P03), algo estaba en
uso: espera un minuto y repite el mismo push. Con `No se revierte…`, resuelve lo que dice el mensaje.

### Qué se queda aunque se revierta todo

| Se queda | Por qué |
|---|---|
| `handle_prepaid_refund_on_cancel` (`0306`), `resolve_fraud_claim`, `resolve_appeal` y `register_appeal_refund` (`0310`) | Impiden cargar dos devoluciones del mismo pedido al negocio, o registran la que ya se envió. Un error en ellas se corrige con una migración nueva |
| Los cargos, las capturas y los pedidos cerrados | Son hechos de dinero |
| Las claves de pedidos manuales (7 días) | Al recuperar, un reintento de esos días devuelve el mismo pedido |
| `payment_block_window_hours`, `validationMinutes` o un permiso de tabla, si alguien los cambió después | La reversión no pisa un cambio posterior: lo dice con un NOTICE |

**Qué se reabre:** el negocio puede cancelar un prepago verificado con un motivo que no devuelve (lo cerraba la `0306`),
dos cargos a la vez pueden dejar el saldo atrasado hasta el siguiente recálculo (`0308`) y una sesión de admin vuelve a
poder escribir tablas del servidor (`0307`).

## Recuperar

1. Anota `select value -> 'validationMinutes' from public.app_settings where key = 'timers';`. La `0305` lo vuelve a
   poner en 8: si alguien había elegido otro valor, hay que reponerlo después.
2. En una rama nueva, con el número siguiente:

   ```bash
   node scripts/version-final-recuperacion.mjs armar recuperar 0313
   ```

   El archivo trae las diez migraciones en orden y, como **última sentencia**, el
   `GRANT EXECUTE ON FUNCTION public.confirm_delivery_payment(uuid, uuid) TO service_role`. Ese permiso no se da aparte ni
   a mano: va en la misma transacción, cuando las protecciones ya están puestas.
3. Ensáyala en local, pasa por Codex y aplícala con `supabase db push`.
4. Comprueba, solo lectura, que `has_function_privilege('service_role', 'public.confirm_delivery_payment(uuid,uuid)',
   'execute')` da `true`.
5. Después la API y al final el panel de negocios.

**Si falla en cualquier punto**, la base sigue revertida y la confirmación, apagada: no hay estado intermedio.

## Ensayo local

```bash
node scripts/db-lock.mjs run -- node scripts/version-final-recuperacion.mjs ensayar
pnpm db:cycle   # el ensayo deja dos migraciones de más en la base local
```

Aplica los dos archivos desde una copia temporal con `supabase-go migration up --local` y comprueba: con una tabla ocupada
la reversión falla sin cambiar nada; libre, entra; con un error inducido en la última línea la recuperación no deja nada a
medias; y al terminar, las funciones, los permisos, la configuración, las claves y los saldos quedan igual que antes de
revertir. Si dice que hay pagos únicos confirmados vivos, son restos de una corrida de tests interrumpida.

**Límite:** `db push` no se ha ensayado contra ningún remoto. En la CLI 2.109.1 `supabase db push` delega en
`supabase-go`, el mismo programa que usa el ensayo, y `supabase migration up` tiene otro motor. Con otra versión de la CLI,
repite el ensayo antes.
