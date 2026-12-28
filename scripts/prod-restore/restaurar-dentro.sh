#!/usr/bin/env bash
# Ensayo de restauración (P0.6): lo que corre DENTRO del contenedor aislado. Lo lanza ensayar.sh; nunca se ejecuta suelto.
# Entrada: /copia con el contenido de 1-base.tar.gpg ya descifrado (en memoria). Guía: Docs/operacion/copia-de-produccion.md §7.
#
#   restaurar   roles → extensiones → esquemas y datos
#   conciliar   saca de lo restaurado lo mismo que trae la copia y lo compara
#   comparar    solo la comparación, con los archivos ya sacados (la usan las pruebas)
#   dinero      totales de cargos y saldos (solo cifras)
set -euo pipefail
export LC_ALL=C
cd "${TINDIVO_DIR_COPIA:-/copia}"
R="$PWD/restaurado"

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
  [ -e faltas.txt ] || fallo 'la copia no trae faltas.txt: es de unos guiones anteriores y no se puede saber qué le falta'
  if [ -s faltas.txt ]; then
    log 'OJO, la copia misma dice que le falta (faltas.txt):'
    sed 's/^/   /' faltas.txt >&2
  else
    log 'faltas.txt: vacío, a la base no le falta nada'
  fi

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
  local W="$R" lista s esquemas=()
  mkdir -p "$W/inventario"
  eval "$TINDIVO_CONSULTAS"
  lista="$(sed "s/.*/'&'/" esquemas-con-datos.txt | paste -sd, -)"
  { echo 'begin transaction isolation level repeatable read read only;'; sql_inventario "$lista"; echo 'commit;'; } |
    psql -X -q -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null 2>"$R/inventario.err" || fallo 'no se pudieron repetir las consultas de la copia'

  # Columnas, restricciones, índices y secuencias no están en el inventario, pero sí en el dump: pg_dump las escribió al
  # sacar la copia. Se comparan esas definiciones con las que da lo restaurado; así sirve también para copias ya hechas.
  while IFS= read -r s; do esquemas+=(--schema="$s"); done <esquemas-con-datos.txt
  pg_restore --schema-only --file="$R/estructura-copia.sql" datos.dump 2>/dev/null || fallo 'no se pudo leer la estructura que trae la copia'
  pg_dump -U supabase_admin -d postgres --schema-only "${esquemas[@]}" --file="$R/estructura-restaurada.sql" 2>/dev/null ||
    fallo 'no se pudo leer la estructura restaurada'
  { pg_restore --data-only --file=- datos.dump 2>/dev/null || echo ERROR; } | grep -E '^(SELECT pg_catalog\.setval\(|ERROR$)' | sort >"$R/secuencias-copia.txt" || true
  { pg_dump -U supabase_admin -d postgres --data-only "${esquemas[@]}" 2>/dev/null || echo ERROR; } | grep -E '^(SELECT pg_catalog\.setval\(|ERROR$)' | sort >"$R/secuencias-restauradas.txt" || true
  ! grep -qx ERROR "$R/secuencias-copia.txt" "$R/secuencias-restauradas.txt" || fallo 'no se pudieron leer las secuencias'
  comparar
}

# Lo que no está no se da por bueno: si falta un archivo, o sale vacío, es un fallo.
comparar() {
  local W="$R" mal=0 f n tipo
  for f in conteos.tsv esquemas-con-datos.txt; do
    [ -s "$f" ] || fallo "la copia no trae $f: no hay con qué comparar"
  done

  # Tablas: mismo conteo y misma suma de verificación de todas las filas.
  if cmp -s conteos.tsv "$W/conteos.tsv"; then
    log "TABLAS IGUALES: $(wc -l <conteos.tsv) tablas, $(awk -F'\t' '{ s += $3 } END { printf "%d", s }' conteos.tsv) filas, misma suma en cada una"
  else
    mal=1
    log 'TABLAS DISTINTAS (filas en la copia → filas restauradas; con las mismas filas, cambió algún valor):'
    [ -s "$W/conteos.tsv" ] || fallo 'no se contó nada en lo restaurado'
    awk -F'\t' '{ k = $1 "." $2 } NR == FNR { filas[k] = $3; suma[k] = $4; next }
      !(k in filas) { print "   " k ": no está en la copia"; next }
      filas[k] != $3 || suma[k] != $4 { print "   " k ": " filas[k] " → " $3 }
      { delete filas[k] }
      END { for (k in filas) print "   " k ": no se restauró" }' conteos.tsv "$W/conteos.tsv" >&2
  fi

  # Inventario, solo de los esquemas de la copia. El orden dentro de una lista de permisos no importa.
  for f in politicas-rls disparadores permisos-relaciones permisos-columnas permisos-funciones storage-buckets storage-resumen migraciones; do
    [ -s "inventario/$f.csv" ] || fallo "la copia no trae inventario/$f.csv: eso no se puede comparar"
    [ -s "$W/inventario/$f.csv" ] || fallo "lo restaurado no dio inventario/$f.csv: eso no se puede comparar"
    normalizar "inventario/$f.csv" >"$R/$f.a"
    normalizar "$W/inventario/$f.csv" >"$R/$f.b"
    n="$(wc -l <"$R/$f.a")"
    # Estas dos pueden estar vacías de verdad: ninguna columna con permiso propio, ningún archivo subido.
    case "$f" in permisos-columnas | storage-resumen) ;; *) [ "$n" -gt 0 ] || fallo "inventario/$f.csv no trae ninguna fila: eso no se puede comparar" ;; esac
    if diff "$R/$f.a" "$R/$f.b" >"$R/$f.diff"; then
      log "igual: $f ($n)"
    else
      mal=1
      log "DISTINTO: $f ($(grep -cE '^[-+<>][^-+]' "$R/$f.diff" || true) líneas)"
    fi
  done

  # Estructura: cada objeto con su definición.
  bloques "$R/estructura-copia.sql" >"$R/exacta.a"
  bloques "$R/estructura-restaurada.sql" >"$R/exacta.b"
  # Solo en las tablas se perdonan los paréntesis: al volver a leer un CHECK, Postgres quita los que sobran (`((a AND b) AND c)`
  # pasa a `(a AND b AND c)`). Se nombran, para que alguien las mire.
  for f in a b; do awk '/^-- Name: [^;]*; Type: TABLE; / { gsub(/[()]/, "") } { print }' "$R/exacta.$f" | sort >"$R/estructura.$f"; done
  for tipo in TABLE INDEX CONSTRAINT; do
    [ "$(cuantos "$tipo" "$R/estructura.a")" -gt 0 ] || fallo "la copia no trae ningún $tipo: la estructura no se puede comparar"
  done
  if cmp -s "$R/estructura.a" "$R/estructura.b"; then
    log "igual: estructura ($(cuantos TABLE "$R/estructura.a") tablas con sus columnas, $(cuantos '(FK |CHECK )?CONSTRAINT' "$R/estructura.a") restricciones, $(cuantos INDEX "$R/estructura.a") índices, $(cuantos SEQUENCE "$R/estructura.a") secuencias, $(wc -l <"$R/estructura.a") objetos en total)"
  else
    mal=1
    log 'DISTINTA: estructura. Objetos que faltan, sobran o cambiaron:'
    distintos estructura | head -n 20 >&2
  fi
  distintos estructura >"$R/de-verdad.txt"
  # Con awk y no con `grep -vf`: el grep de esta imagen, con una lista vacía, no deja pasar nada.
  distintos exacta | awk 'FILENAME != "-" { vista[$0]; next } !($0 in vista)' "$R/de-verdad.txt" - >"$R/parentesis.txt"
  if [ -s "$R/parentesis.txt" ]; then
    log 'OJO, tablas que solo difieren en paréntesis; no cuenta como diferencia:'
    cat "$R/parentesis.txt" >&2
  fi
  for f in copia restauradas; do [ -e "$R/secuencias-$f.txt" ] || fallo 'no se leyó por dónde va cada secuencia'; done
  if cmp -s "$R/secuencias-copia.txt" "$R/secuencias-restauradas.txt"; then
    log "igual: por dónde va cada secuencia ($(wc -l <"$R/secuencias-copia.txt"))"
  else
    mal=1
    log 'DISTINTO: por dónde va alguna secuencia'
  fi

  [ -e storage-objetos.jsonl ] || fallo 'la copia no trae storage-objetos.jsonl: no se sabe qué archivos hay'
  cmp -s storage-objetos.jsonl "$W/storage-objetos.jsonl" || {
    mal=1
    log 'DISTINTA: la lista de archivos de Storage'
  }
  [ "$mal" = 0 ] || fallo 'lo restaurado no es igual a la copia'
  log 'CONCILIADA: lo restaurado es igual a la copia'
}

# Un objeto por línea: su cabecera de pg_dump y su definición. Fuera, lo que no es un objeto y depende del orden, y lo que ya se
# comparó con el inventario (permisos y políticas).
bloques() {
  [ -s "$1" ] || return 0
  awk 'function sale() { if (cab != "" && cab !~ /; Type: (ACL|POLICY);/) print cab cuerpo }
    /^-- Name: .*; Type: .*; Schema: .*; Owner: / { sale(); cab = $0; cuerpo = ""; next }
    /^$/ || /^--$/ || /^SET default_/ || /^\\(un)?restrict / || /^-- PostgreSQL database dump complete/ { next }
    { cuerpo = cuerpo "\001" $0 }
    END { sale() }' "$1" | sort
}
distintos() { # tipo y nombre de cada objeto que no es igual en los dos lados
  { diff "$R/$1.a" "$R/$1.b" || true; } | sed -nE 's/^[-+<>] ?-- Name: (.*); Type: ([^;]*); Schema: ([^;]*); .*/   \2 \3.\1/p' | sort -u
}
cuantos() { grep -cE "^-- Name: .*; Type: $1; Schema: " "$2" || true; }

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
  restaurar | conciliar | comparar | dinero) "$1" ;;
  *) fallo 'modo desconocido' ;;
esac
