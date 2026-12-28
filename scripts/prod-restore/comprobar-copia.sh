#!/usr/bin/env bash
# ¿Sirve esta copia para aplicar la base hoy? Lo usa el paso 5 de Docs/operacion/ventana-prod.md. No abre la copia ni pide la clave.
#
#   bash scripts/prod-restore/comprobar-copia.sh [carpeta]      # sin carpeta: la última prod-…Z de ~/tindivo-copias
#
# Vale solo una copia entera de hoy, sacada entre las 05:00 y las 12:00 de Lima. Dice BIEN (código 0) o PARA y por qué (1).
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
# Solo la de esta mañana: así no queda fuera nada de la noche, sea un pedido, un efectivo confirmado o un reclamo.
hoy="$(TZ='<-05>5' date +%Y%m%d)"
dia="$(TZ='<-05>5' date -d "$iso" +%Y%m%d)"
hora="$(TZ='<-05>5' date -d "$iso" +%H%M%S)"
[ "$dia" = "$hoy" ] || para 'no es de hoy: saca una esta mañana'
[[ ! "$hora" < 050000 ]] || para 'es de antes de las 05:00: la noche podía no haber terminado'
[[ ! "$hora" > 120000 ]] || para 'es de después de las 12:00: la ventana ya no se hace hoy'
echo 'BIEN: es de esta mañana y está entera'
