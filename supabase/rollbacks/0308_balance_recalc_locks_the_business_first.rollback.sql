-- Rollback de 0308: `recalc_business_balance` vuelve al cuerpo de la 0179 (sin el bloqueo previo de la
-- fila del negocio). Misma firma y mismos permisos (solo `service_role`).
-- Reabre CAX-002: dos cargos simultáneos del mismo negocio pueden dejar `balance_due` por debajo de la
-- suma de sus cargos pendientes hasta el siguiente recálculo. El libro (`business_charges`) no cambia.
-- Lo que permanece: los saldos que la reconciliación de la 0308 corrigió se quedan corregidos (son la
-- suma real de los cargos pendientes); no hay nada que deshacer.

CREATE OR REPLACE FUNCTION public.recalc_business_balance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
DECLARE
  v_business_id uuid := COALESCE(NEW.business_id, OLD.business_id);
BEGIN
  UPDATE public.businesses b
     SET balance_due = COALESCE((
           SELECT SUM(bc.amount)
             FROM public.business_charges bc
            WHERE bc.business_id = v_business_id
              AND bc.status = 'pending'
         ), 0)
   WHERE b.id = v_business_id;
  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION public.recalc_business_balance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalc_business_balance() TO service_role;
