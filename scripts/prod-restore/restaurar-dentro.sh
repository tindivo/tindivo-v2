#!/usr/bin/env bash
# Ensayo de restauración (P0.6): lo que corre DENTRO del contenedor aislado. Lo lanza ensayar.sh; nunca se ejecuta suelto.
# Entrada: /copia con el contenido de 1-base.tar.gpg ya descifrado (en memoria). Guía: Docs/operacion/copia-de-produccion.md §7.
#
#   restaurar   roles → extensiones → esquemas y datos
#   conciliar   repite sobre lo restaurado las mismas consultas de la copia y compara archivo por archivo
#   dinero      totales de cargos y saldos (solo cifras)
set -euo pipefail
export LC_ALL=C
cd /copia
R=/copia/restaurado

log() { printf '[restauracion] %s\n' "$*" >&2; }
fallo() {
  log "ERROR: $*"
  exit 1
}
# supabase_admin es el superusuario de la imagen: hace falta para devolver cada objeto a su dueño (auth, storage).
bd() { psql -X -q -U supabase_admin -d postgres -v ON_ERROR_STOP=1 "$@"; }

restaurar() {
  sha256sum -c MANIFEST.sha256 >/dev/null 2>&1 || fallo 'algún archivo no coincide con el manifiesto de la copia'
  mkdir -p "$R"

  # 1. Roles. Los de la plataforma ya existen en la imagen: ese es el único error admitido.
  psql -X -q -U supabase_admin -d postgres -f roles.sql >/dev/null 2>"$R/roles.err" || true
  local otros
  otros="$(grep 'ERROR:' "$R/roles.err" | grep -vcE 'ERROR:  role "[^"]*" already exists$' || true)"
  log "roles: $(grep -c '^CREATE ROLE' roles.sql) en la copia, $(grep -cE 'already exists$' "$R/roles.err" || true) ya estaban"
  [ "$otros" = 0 ] || fallo "roles.sql dio $otros error(es) distintos de «ya existe»"

  # 2. Los esquemas que trae la copia se quitan de la imagen (vienen vacíos o de una versión vieja) y los crea el dump.
  local s
  while IFS= read -r s; do
    [[ "$s" =~ ^[a-z_][a-z0-9_]*$ ]] || fallo 'nombre de esquema inesperado'
    PGOPTIONS='-c client_min_messages=error' bd -c "drop schema if exists \"$s\" cascade"
  done <esquemas-con-datos.txt

  # 3. Extensiones, antes que las tablas que las usan. pg_dump por esquemas no las lleva; salen del inventario.
  local n v e donde
  while IFS=, read -r n v e _; do
    [ "$n" != extname ] || continue
    [[ "$n" =~ ^[A-Za-z0-9_-]+$ && "$v" =~ ^[A-Za-z0-9_.-]+$ && "$e" =~ ^[a-z_][a-z0-9_]*$ ]] || fallo 'extensión con un nombre inesperado'
    [ "$(bd -At -c "select count(*) from pg_extension where extname = '$n'")" = 0 ] || continue
    donde=''
    if [ "$e" != pg_catalog ]; then
      donde="with schema \"$e\""
      PGOPTIONS='-c client_min_messages=error' bd -c "create schema if not exists \"$e\""
    fi
    if ! bd -c "create extension \"$n\" $donde version '$v'" 2>/dev/null; then
      bd -c "create extension \"$n\" $donde" 2>/dev/null || fallo "la imagen no tiene la extensión $n"
      log "aviso: $n $v no está en la imagen; se usó la $(bd -At -c "select extversion from pg_extension where extname = '$n'")"
    fi
  done <inventario/extensiones.csv

  # 4. Esquema y datos. Para en el primer error. Los disparadores se crean después de los datos: no se disparan.
  if ! pg_restore -U supabase_admin -d postgres --exit-on-error datos.dump 2>"$R/pg_restore.err"; then
    log 'pg_restore falló en este objeto (sin el texto del error, que puede llevar datos):'
    grep -oE '^pg_restore: from TOC entry [0-9]+; [0-9]+ [0-9]+ [A-Z ]+' "$R/pg_restore.err" >&2 || true
    exit 1
  fi
  bd -c 'analyze'
  log "restaurada: $(grep -c ' TABLE DATA ' datos.toc.txt) tablas con datos"
  # Los trabajos programados NO se activan aquí: borrarían o cancelarían datos de la copia antes de compararla.
  log "trabajos programados: $(grep -cE '^[0-9]+,' inventario/cron-jobs.csv 2>/dev/null || true) en la copia, sin activar"
}

# Se compara con las MISMAS consultas que usó la copia: ensayar.sh las lee de su guion y las pasa en TINDIVO_CONSULTAS.
# Y con el mismo usuario, `postgres`: con otro cambia cómo Postgres escribe las políticas (`auth.uid()` o `uid()`).
conciliar() {
  local W="$R" lista mal=0 f
  mkdir -p "$W/inventario"
  eval "$TINDIVO_CONSULTAS"
  lista="$(sed "s/.*/'&'/" esquemas-con-datos.txt | paste -sd, -)"
  { echo 'begin transaction isolation level repeatable read read only;'; sql_inventario "$lista"; echo 'commit;'; } |
    psql -X -q -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null 2>"$R/inventario.err" || fallo 'no se pudieron repetir las consultas de la copia'

  # Tablas: mismo conteo y misma suma de verificación de todas las filas.
  if cmp -s conteos.tsv "$W/conteos.tsv"; then
    log "TABLAS IGUALES: $(wc -l <conteos.tsv) tablas, $(awk -F'\t' '{ s += $3 } END { printf "%d", s }' conteos.tsv) filas, misma suma en cada una"
  else
    mal=1
    log 'TABLAS DISTINTAS (filas en la copia → filas restauradas; con las mismas filas, cambió algún valor):'
    awk -F'\t' '{ k = $1 "." $2 } NR == FNR { filas[k] = $3; suma[k] = $4; next }
      !(k in filas) { print "   " k ": no está en la copia"; next }
      filas[k] != $3 || suma[k] != $4 { print "   " k ": " filas[k] " → " $3 }
      { delete filas[k] }
      END { for (k in filas) print "   " k ": no se restauró" }' conteos.tsv "$W/conteos.tsv" >&2
  fi

  # Estructura y permisos, solo de los esquemas de la copia. El orden dentro de una lista de permisos no importa.
  for f in politicas-rls disparadores permisos-relaciones permisos-columnas permisos-funciones storage-buckets storage-resumen migraciones; do
    [ -e "inventario/$f.csv" ] || continue
    if diff <(normalizar "inventario/$f.csv") <(normalizar "$W/inventario/$f.csv") >"$R/$f.diff" 2>&1; then
      log "igual: $f"
    else
      mal=1
      log "DISTINTO: $f ($(grep -cE '^[-+<>][^-+]' "$R/$f.diff" || true) líneas)"
    fi
  done
  cmp -s storage-objetos.jsonl "$W/storage-objetos.jsonl" || {
    mal=1
    log 'DISTINTA: la lista de archivos de Storage'
  }
  [ "$mal" = 0 ] || fallo 'lo restaurado no es igual a la copia'
  log 'CONCILIADA: lo restaurado es igual a la copia'
}

# Deja solo los esquemas de la copia, ordena cada lista de permisos {a,b,c} y trata igual «solo el dueño, con todo» escrito
# y sin escribir: es el valor por defecto de Postgres, y pg_dump no lo escribe.
normalizar() {
  local esquemas
  esquemas="$(paste -sd'|' esquemas-con-datos.txt)"
  case "$1" in
    *permisos-* | *disparadores* | *politicas*) grep -E "^($esquemas)," "$1" || true ;;
    *) cat "$1" ;;
  esac | awk '{
    salida = ""
    while (match($0, /\{[^{}"]*\}/)) {
      n = split(substr($0, RSTART + 1, RLENGTH - 2), p, ",")
      for (i = 2; i <= n; i++) { v = p[i]; for (j = i - 1; j > 0 && p[j] > v; j--) p[j + 1] = p[j]; p[j + 1] = v }
      lista = ""
      for (i = 1; i <= n; i++) lista = lista (i > 1 ? "," : "") p[i]
      split(lista, d, /[=\/]/)
      lista = (n == 1 && d[1] == d[3] && (d[2] == "arwdDxtm" || d[2] == "rwU")) ? "" : "{" lista "}"
      salida = salida substr($0, 1, RSTART - 1) lista
      $0 = substr($0, RSTART + RLENGTH)
    }
    print salida $0
  }'
}

dinero() {
  bd -At -F ' · ' <<'SQL' | sed 's/^/[restauracion] DINERO /' >&2
select 'cargos', count(*), 'suma', coalesce(sum(amount), 0) from public.business_charges;
select 'cargos ' || status, count(*), 'suma', sum(amount) from public.business_charges group by status order by status;
select 'saldo de los negocios', count(*), 'suma', coalesce(sum(balance_due), 0) from public.businesses;
select 'negocios con el saldo distinto de sus cargos pendientes', count(*) from public.businesses b
 where b.balance_due is distinct from coalesce((select sum(c.amount) from public.business_charges c
        where c.business_id = b.id and c.status = 'pending'), 0);
select 'pedidos', count(*) from public.orders;
SQL
}

case "${1:-}" in
  restaurar | conciliar | dinero) "$1" ;;
  *) fallo 'modo desconocido' ;;
esac
