#!/usr/bin/env bash
# Ensayo de restauración (P0.6): restaura una copia de scripts/prod-backup en un Postgres aislado de este PC y la concilia.
# Guía: Docs/operacion/copia-de-produccion.md §7.
#
#   bash -p scripts/prod-restore/ensayar.sh <carpeta-de-la-copia>
#
# No toca ninguna base existente: crea dos contenedores suyos, SIN RED (ni internet, ni este PC, ni la pila local), con los
# datos en memoria (tmpfs) y sin registro en disco. Al terminar, bien o mal, los borra. No hay opción para restaurar en otro sitio.
#
# Código 0 = base y archivos probados. 3 = SOLO la base: la copia no trae archivos. Cualquier otro = la copia NO quedó probada.
# La misma puerta que copia.sh y verificar.sh: solo palabras reservadas antes de comprobar que bash arrancó con -p.
_c0=''
case "$-:${SHELLOPTS@a}" in
  *p*:*x*) _c0=${_c0:?"SHELLOPTS viene exportado del entorno: abre una ventana nueva de Git Bash y lanza con bash -p"} ;;
  *p*:*) ;;
  *) _c0=${_c0:?"lanza el guion con «bash -p» (bash -p scripts/prod-restore/ensayar.sh <carpeta>)"} ;;
esac
unset _c0
set -euo pipefail
set +x
set +a
umask 077
export LC_ALL=C

unset NODE_OPTIONS NODE_DEBUG NODE_DEBUG_NATIVE NODE_PATH DOCKER_HOST DOCKER_CONTEXT TINDIVO_CONSULTAS
_aqui="${BASH_SOURCE[0]//\\//}"
case "$_aqui" in */*) _aqui="${_aqui%/*}" ;; *) _aqui=. ;; esac
# comun.sh limpia el entorno, y trae la clave, gpg y el Docker de este PC. DIR_GUIONES queda en scripts/prod-backup.
# shellcheck source=scripts/prod-backup/comun.sh
source "$_aqui/../prod-backup/comun.sh"
AQUI="$(cd "$_aqui" && pwd)"

# La misma versión que usa la pila local, fijada por digest.
IMAGEN_STORAGE='public.ecr.aws/supabase/storage-api@sha256:1dbe962d9862ef12e20357f9d7ba5431989c1daf4a556d6cb20ee4efd1c57320'
BASE="tindivo-restauracion-$$"
ARCHIVOS="tindivo-restauracion-archivos-$$"

CARPETA="${1:-}"
[ $# -eq 1 ] && [ -d "$CARPETA" ] || {
  echo 'Uso: bash -p scripts/prod-restore/ensayar.sh <carpeta-de-la-copia>' >&2
  exit 64
}

limpiar() {
  local rc=$?
  set +e
  CLAVE=''
  # Solo los dos que creó ESTA corrida, por su nombre exacto.
  dk rm -f -v "$ARCHIVOS" "$BASE" >/dev/null 2>&1
  cerrar_gpg
  if [ -n "$MOTOR_DOCKER" ] && [ -n "$(dk ps -a -q --filter "name=^($BASE|$ARCHIVOS)\$")" ]; then
    log "OJO: quedó un contenedor con datos: docker rm -f -v $ARCHIVOS $BASE"
    rc=1
  fi
  [ "$rc" = 0 ] || [ "$rc" = 3 ] || log 'El ensayo NO terminó bien: esta copia no queda probada.'
  exit "$rc"
}
trap limpiar EXIT
trap 'exit 130' INT TERM

INICIO=$(date +%s)
paso '1. La copia'
comprobar_herramientas
# Un cierre a la fuerza (ventana matada, PC apagado a medias) no pasa por limpiar(): el contenedor sigue vivo con la copia abierta.
VIEJOS="$(dk ps -a --filter label=tindivo-restauracion --format '{{.Names}}' | paste -sd' ' -)"
if [ -n "$VIEJOS" ]; then
  log 'OJO: de un ensayo anterior quedó la copia ABIERTA, con los datos de los clientes en claro. Si no hay otro ensayo corriendo ahora, bórrala con:'
  log "  docker rm -f -v $VIEJOS"
  fallo 'no se empieza otro ensayo hasta que esté borrado'
fi
[ ! -e "$CARPETA/INCOMPLETA.txt" ] || fallo 'esta copia quedó marcada como INCOMPLETA'
[ -s "$CARPETA/SHA256SUMS" ] && [ -s "$CARPETA/1-base.tar.gpg" ] || fallo 'faltan SHA256SUMS o 1-base.tar.gpg'
(cd "$CARPETA" && sha256sum -c SHA256SUMS >&2) || fallo 'algún archivo cifrado está dañado'
[ ! -s "$CARPETA/2-storage.tar.gpg" ] || dk image inspect "$IMAGEN_STORAGE" >/dev/null 2>&1 ||
  fallo "falta la imagen de Storage. Bájala con: docker pull $IMAGEN_STORAGE"
DESTINO="$(sed -nE 's/^destino: *(local|prod) .*/\1/p' "$CARPETA/RESUMEN.txt" 2>/dev/null || true)"
SELLO="$(sed -nE 's/^tomada \(UTC\): *([0-9]{8}T[0-9]{6}Z).*/\1/p' "$CARPETA/RESUMEN.txt" 2>/dev/null || true)"
[ -n "$DESTINO" ] && [ -n "$SELLO" ] || fallo 'RESUMEN.txt no dice de qué base es la copia o cuándo se tomó'
PERMITIR=0
case "$DESTINO" in
  local) PERMITIR=1 DE_DONDE='copia LOCAL, de prueba: no cierra la casilla de A1' ;;
  prod) DE_DONDE='copia de PRODUCCIÓN' ;;
esac
DE_DONDE="$DE_DONDE · tomada el $(TZ='<-05>5' date -d "${SELLO:0:4}-${SELLO:4:2}-${SELLO:6:2} ${SELLO:9:2}:${SELLO:11:2}Z" '+%d/%m/%Y a las %H:%M'), hora de Lima"
log "$DE_DONDE"
preparar_gpg
pedir_clave una "$PERMITIR"

paso '2. Un Postgres aislado: sin red y en memoria'
# --log-driver none: los registros de Postgres pueden citar una fila y Docker los guardaría en el disco.
POSTGRES_PASSWORD="$(node -p 'require("node:crypto").randomBytes(24).toString("hex")')"
export POSTGRES_PASSWORD
dk run -d --name "$BASE" --label tindivo-restauracion=1 --network none --log-driver none \
  --tmpfs "/var/lib/postgresql/data:rw,size=${TMPFS_MB}m" --tmpfs "/copia:rw,size=${TMPFS_MB}m,mode=0700" --tmpfs /tmp:rw,size=256m,mode=1777 \
  --memory "$((TMPFS_MB * 2 + 1024))m" --memory-swap "$((TMPFS_MB * 2 + 1024))m" \
  -e POSTGRES_PASSWORD "$IMAGEN_PG" >/dev/null
unset POSTGRES_PASSWORD
# Escucha en 127.0.0.1 solo cuando ya terminó de prepararse (mientras tanto, solo por su socket).
i=0
until dk exec "$BASE" pg_isready -q -U supabase_admin -h 127.0.0.1 >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -le 120 ] || fallo 'el Postgres aislado no arrancó en 2 minutos'
  sleep 1
done
[ "$(dk inspect --format '{{.HostConfig.NetworkMode}}' "$BASE")" = none ] || fallo 'el contenedor tiene red: no se sigue'
log "listo: $(dk exec "$BASE" psql -X -At -U supabase_admin -d postgres -c 'show server_version')"

paso '3. Restaurar la base'
# Mientras restaura no puede correr ningún trabajo programado, ni siquiera uno que traiga la imagen.
dk exec "$BASE" psql -X -q -U supabase_admin -d postgres -c "alter system set cron.launch_active_jobs = off" -c 'select pg_reload_conf()' >/dev/null
descifrar <"$CARPETA/1-base.tar.gpg" | dk exec -i "$BASE" tar -xf - --no-same-owner -C /copia
TINDIVO_GUION="$(cat "$AQUI/restaurar-dentro.sh")"
export TINDIVO_GUION
dentro() { dk exec -e TINDIVO_GUION -e TINDIVO_CONSULTAS "$BASE" bash -c 'eval "$TINDIVO_GUION"' guion "$1"; }
dentro restaurar

paso '4. Conciliar: las mismas consultas de la copia, sobre lo restaurado'
TINDIVO_CONSULTAS="$(sed -n '/^SQL_ROLES="/,/gr\.rolname;"$/p; /^sql_inventario() {/,/^}/p' "$DIR_GUIONES/en-contenedor.sh")"
export TINDIVO_CONSULTAS
[[ "$TINDIVO_CONSULTAS" == *'SQL_ROLES='*'sql_inventario()'*'INVENTARIO_OK'* ]] || fallo 'no se pudieron leer las consultas de la copia'
dentro conciliar
dentro dinero

paso '5. Archivos de Storage'
N_ARCHIVOS=0
if [ -s "$CARPETA/2-storage.tar.gpg" ]; then
  SERVICE_KEY='' AUTH_JWT_SECRET=''
  # Un secreto y una clave de servicio de usar y tirar: nada de la pila local ni de producción.
  read -r AUTH_JWT_SECRET SERVICE_KEY < <(node -e '
    const c = require("node:crypto"), s = c.randomBytes(32).toString("hex"), b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
    const t = `${b({ alg: "HS256", typ: "JWT" })}.${b({ role: "service_role", iss: "ensayo", exp: Math.floor(Date.now() / 1000) + 7200 })}`
    console.log(s, `${t}.${c.createHmac("sha256", s).update(t).digest("base64url")}`)')
  FS_XATTR="$(cat "$AQUI/xattr-en-memoria.cjs")"
  export AUTH_JWT_SECRET SERVICE_KEY FS_XATTR ANON_KEY="$SERVICE_KEY"
  dk run -d --name "$ARCHIVOS" --label tindivo-restauracion=1 --network "container:$BASE" --log-driver none \
    --tmpfs "/mnt:rw,size=${TMPFS_MB}m,mode=0700" --tmpfs "/archivos:rw,size=${TMPFS_MB}m,mode=0700" \
    -e AUTH_JWT_SECRET -e SERVICE_KEY -e ANON_KEY -e FS_XATTR -e DATABASE_URL=postgresql://supabase_storage_admin@127.0.0.1:5432/postgres \
    -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/mnt -e TENANT_ID=ensayo -e STORAGE_S3_REGION=ensayo -e GLOBAL_S3_BUCKET=ensayo \
    -e FILE_SIZE_LIMIT=524288000 -e UPLOAD_FILE_SIZE_LIMIT=524288000 -e UPLOAD_FILE_SIZE_LIMIT_STANDARD=524288000 \
    -e ENABLE_IMAGE_TRANSFORMATION=false -e S3_PROTOCOL_ENABLED=false --entrypoint sh "$IMAGEN_STORAGE" \
    -c 'printf %s "$FS_XATTR" >node_modules/fs-xattr/index.js && unset FS_XATTR && exec docker-entrypoint.sh node dist/start/server.js' >/dev/null
  unset AUTH_JWT_SECRET SERVICE_KEY ANON_KEY FS_XATTR
  i=0
  until dk exec "$ARCHIVOS" node -e 'fetch("http://127.0.0.1:5000/status").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -le 60 ] || fallo 'el Storage aislado no arrancó'
    sleep 1
  done
  descifrar <"$CARPETA/2-storage.tar.gpg" | dk exec -i "$ARCHIVOS" tar -xf - -C /archivos
  # Los archivos tienen que ser los de ESTA base: la parte 2 lleva dentro la huella de la parte 1.
  LISTA_1="$(dk exec "$BASE" sha256sum /copia/storage-objetos.jsonl | cut -c1-64)"
  BASE_1="$(dk exec "$BASE" sha256sum /copia/MANIFEST.sha256 | cut -c1-64)"
  N_ARCHIVOS="$(dk exec -i "$ARCHIVOS" node --input-type=module - "$LISTA_1" "$BASE_1" <"$AQUI/subir-storage.mjs")" || fallo 'los archivos de Storage no quedaron iguales'
else
  log 'la copia no trae la parte 2: los archivos NO se prueban'
fi

FALTAS="$(dk exec "$BASE" cat /copia/faltas.txt)"
while IFS= read -r f; do [ -z "$f" ] || log "OJO, a la copia le falta: $(texto_falta_base "$f" || echo "$f")"; done <<<"$FALTAS"
TARDO="Tardó $(($(date +%s) - INICIO)) s. Los contenedores se borran ahora."
if [ "$N_ARCHIVOS" -gt 0 ]; then
  paso "RESTAURACIÓN PROBADA: base y archivos ($N_ARCHIVOS) · $DE_DONDE. $TARDO"
else
  paso "SOLO la base: se restauró igual, pero no había ningún archivo que probar · $DE_DONDE. $TARDO"
  exit 3
fi
