#!/usr/bin/env bash
# ¿Sirve esta copia para aplicar la base hoy? Lo usa el paso 5 de Docs/operacion/ventana-prod.md. No abre la copia ni pide la clave.
#
#   bash scripts/prod-restore/comprobar-copia.sh [carpeta]      # sin carpeta: la última prod-…Z de ~/tindivo-copias
#
# Última línea y código: BIEN (0) · DE ANOCHE (3), que solo vale con la consulta que imprime en cero · PARA (1).
set -uo pipefail

para() {
  echo "PARA: $*"
  exit 1
}

copia="${1:-}"
if [ -z "$copia" ]; then
  for c in "$HOME"/tindivo-copias/prod-*Z; do [ ! -d "$c" ] || copia="$c"; done
fi
[ -n "$copia" ] && [ -d "$copia" ] || para 'no hay ninguna copia de producción en ~/tindivo-copias'
echo "$copia"

# 1. Entera.
[ ! -e "$copia/INCOMPLETA.txt" ] || para 'la copia no terminó (INCOMPLETA.txt)'
for f in 1-base.tar.gpg 2-storage.tar.gpg SHA256SUMS RESUMEN.txt PARCIAL.txt; do
  [ -s "$copia/$f" ] || para "a la copia le falta $f"
done
for f in 1-base.tar.gpg 2-storage.tar.gpg; do
  grep -qF "$f" "$copia/SHA256SUMS" || para "SHA256SUMS no nombra $f"
done
(cd "$copia" && sha256sum -c SHA256SUMS >/dev/null 2>&1) || para 'algún archivo cifrado está dañado'
grep -q '^destino: *prod ' "$copia/RESUMEN.txt" || para 'no es una copia de producción'
# Que falte la configuración externa es lo esperado. Cualquier otro motivo, no.
grep -q '^- sin configuración externa' "$copia/PARCIAL.txt" || para 'PARCIAL.txt no es el que se esperaba'
otros="$(grep '^- ' "$copia/PARCIAL.txt" | grep -v '^- sin configuración externa' || true)"
[ -z "$otros" ] || para "a la copia le falta algo más que la configuración externa:
$otros"

# 2. De cuándo es. Lima es UTC-5 todo el año.
sello="$(sed -n 's/^tomada (UTC): *\([0-9]\{8\}T[0-9]\{6\}Z\).*/\1/p' "$copia/RESUMEN.txt")"
[ -n "$sello" ] || para 'RESUMEN.txt no dice cuándo se tomó'
iso="${sello:0:4}-${sello:4:2}-${sello:6:2} ${sello:9:2}:${sello:11:2}:${sello:13:2}Z"
echo "tomada el $(TZ='<-05>5' date -d "$iso" '+%d/%m/%Y a las %H:%M'), hora de Lima"
hoy="$(TZ='<-05>5' date +%Y%m%d)"
[[ ! "$sello" < "${hoy}T040000Z" ]] || para 'es de antes de las 23:00 de anoche: no lleva todo el servicio'
if [[ "$sello" < "${hoy}T100000Z" ]]; then
  cat <<TXT
Hay negocios que cierran después de las 23:00. Pega esto en el SQL Editor:

select (select count(*) from public.orders where status::text not in ('delivered', 'cancelled'))
     + (select count(*) from public.courier_orders where status::text not in ('delivered', 'cancelled')) as sin_terminar,
       (select count(*) from public.orders where updated_at > '$iso')
     + (select count(*) from public.courier_orders where updated_at > '$iso')
     + (select count(*) from public.business_charges where created_at > '$iso' or settled_at > '$iso') as despues_de_la_copia;

DE ANOCHE: vale solo si las dos cifras salen en 0. Si no, saca otra ahora.
TXT
  exit 3
fi
echo 'BIEN: es de esta mañana y está entera'
