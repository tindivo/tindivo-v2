// Ensayo de restauración (P0.6), archivos de Storage. Corre DENTRO del contenedor de Storage aislado; lo lanza ensayar.sh.
//
// Lee /archivos (2-storage.tar.gpg ya descifrado, en memoria): MANIFEST.json y objetos/<bucket>/<id>. Sube cada archivo con su
// bucket y su nombre originales por la API de Storage, lo vuelve a bajar y compara su sha256 con el del manifiesto.
// Solo habla con 127.0.0.1: comparte la red del contenedor de la base, que no tiene salida. Imprime cifras, nunca nombres.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const RAIZ = '/archivos'
const API = 'http://127.0.0.1:5000'
const autorizacion = { authorization: `Bearer ${process.env.SERVICE_KEY}` }
const sha256 = (b) => createHash('sha256').update(b).digest('hex')
const decir = (m) => console.error(`[restauracion] ${m}`)

const manifiesto = JSON.parse(readFileSync(`${RAIZ}/MANIFEST.json`, 'utf8'))
const esperado = new Map(manifiesto.entradas.map((e) => [e.ruta, e.sha256]))
const [listaDeLaBase, manifiestoDeLaBase] = process.argv.slice(2)
if (!listaDeLaBase || manifiesto.lista_sha256 !== listaDeLaBase || manifiesto.base_manifiesto_sha256 !== manifiestoDeLaBase) {
  decir('estos archivos no son de la misma copia que la base')
  process.exit(1)
}
const cuenta = { en_la_copia: manifiesto.objetos.length, sin_archivo: 0, subidos: 0, iguales: 0, fallos: 0, bytes: 0 }

for (const [i, o] of manifiesto.objetos.entries()) {
  if (!o.ruta) {
    cuenta.sin_archivo++
    continue
  }
  const cuerpo = readFileSync(`${RAIZ}/${o.ruta}`)
  const ruta = `${encodeURIComponent(o.bucket)}/${o.nombre.split('/').map(encodeURIComponent).join('/')}`
  const subida = await fetch(`${API}/object/${ruta}`, {
    method: 'POST',
    headers: { ...autorizacion, 'content-type': o.mimetype ?? 'application/octet-stream', 'x-upsert': 'true' },
    body: cuerpo,
  })
  await subida.arrayBuffer()
  if (!subida.ok) {
    cuenta.fallos++
    decir(`el archivo ${i + 1} no se pudo subir: HTTP ${subida.status}`)
    continue
  }
  cuenta.subidos++
  const bajada = await fetch(`${API}/object/authenticated/${ruta}`, { headers: autorizacion })
  const vuelto = Buffer.from(await bajada.arrayBuffer())
  if (bajada.ok && sha256(vuelto) === esperado.get(o.ruta)) {
    cuenta.iguales++
    cuenta.bytes += vuelto.length
  } else {
    cuenta.fallos++
    decir(`el archivo ${i + 1} no volvió igual: HTTP ${bajada.status}`)
  }
}

decir(`ARCHIVOS ${Object.entries(cuenta).map(([k, v]) => `${k}=${v}`).join(' ')}`)
console.log(cuenta.iguales) // lo lee ensayar.sh
process.exit(cuenta.fallos === 0 && cuenta.iguales === cuenta.en_la_copia ? 0 : 1)
