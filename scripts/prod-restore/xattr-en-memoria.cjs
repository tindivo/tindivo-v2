// Solo para el Storage aislado del ensayo. Storage guarda el tipo de cada archivo en «atributos extendidos» del disco, y la memoria
// (tmpfs) de Docker en Windows no los admite. En vez de escribir en el disco los comprobantes de los clientes, se guardan aquí.
// ensayar.sh lo pone en lugar de `fs-xattr`; el contenido de los archivos y la base no pasan por aquí.
const todos = new Map()
const de = (ruta) => todos.get(ruta) ?? todos.set(ruta, new Map()).get(ruta)
const falta = () => Object.assign(new Error('ENODATA'), { code: 'ENODATA' })

exports.getSync = (ruta, k) => {
  if (!de(ruta).has(k)) throw falta()
  return de(ruta).get(k)
}
exports.setSync = (ruta, k, v) => void de(ruta).set(k, Buffer.from(v))
exports.listSync = (ruta) => [...de(ruta).keys()]
exports.removeSync = (ruta, k) => void de(ruta).delete(k)
exports.get = async (...a) => exports.getSync(...a)
exports.set = async (...a) => exports.setSync(...a)
exports.list = async (...a) => exports.listSync(...a)
exports.remove = async (...a) => exports.removeSync(...a)
