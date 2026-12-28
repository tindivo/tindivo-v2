/**
 * Barrido de mundos de test huérfanos — DB LOCAL, antes y después de la suite.
 *
 * Los helpers (`cleanup`, `cleanupLedgerWorld`) ya borran lo suyo, y cuando la
 * suite termina —aunque sea en rojo— funcionan. Lo que no cubren es la corrida
 * que NO termina: un Ctrl-C, un crash del runner, un `vitest --watch` cerrado a
 * lo bruto. Ahí el `afterAll` nunca corre y el negocio inventado se queda en la
 * base para siempre.
 *
 * No es teórico: el 2026-08-11 había 71 negocios y 110 usuarios acumulados así,
 * una corrida abortada tras otra. Ninguno de los dos scripts de limpieza los
 * alcanzaba —`seed-e2e-clean` filtra por `customer_user_id` (estos lo tienen
 * NULL) y el `wipe()` de `seed-demo-board` solo barre los dos negocios e2e
 * fijos— así que crecían sin techo hasta que la cajera y el motorizado abrían
 * sus tableros y veían cientos de pedidos ajenos.
 *
 * Por eso barre en el SETUP y no solo en el teardown: el teardown tampoco corre
 * si matas el proceso. Barrer al arrancar es lo único que garantiza que la
 * basura de la corrida anterior no sobreviva a la siguiente.
 *
 * Se identifica por NOMBRE porque es lo único que estos mundos comparten: sus
 * ids son aleatorios. Los nombres son exclusivos de los fixtures —ningún
 * negocio real ni del seed e2e se llama así—, y el guard anti-producción de
 * `local-db.ts` (aborta si la URL no es 127.0.0.1) se hereda al importarlo.
 */
import type { TestProject } from 'vitest/node'
import { assertDbLock } from '../../scripts/db-lock-guard.mjs'
import { cleanupPhoneSecurityFixtures } from './lib/__tests__/helpers/phone-security-fixtures'

// `local-db.ts` se importa de forma dinámica (más abajo) para que el candado
// se compruebe ANTES de que exista un cliente contra la base.
type LocalDb = typeof import('./lib/__tests__/helpers/local-db.ts')
let db: LocalDb['localClient']
let TELEFONOS_FIXTURE: LocalDb['TELEFONOS_FIXTURE']

/** Negocios que crean los fixtures. Ver `local-db.ts` y `ledger-fixtures.ts`. */
const NEGOCIOS_FIXTURE = [
  'ZZ Test número único',
  'La Florencia (cash test)', // seedContraentregaOrder
  'La Florencia (timer test)', // seedPrepaidOrder
  'Test Restaurant Integration', // seedFraudClaim
  'La Florencia (promo test)', // promo-free-delivery: la segunda sede del caso 12(a)
]
/** `Ledger Test <hash>` — el hash es aleatorio, así que va por prefijo. */
const PREFIJO_LEDGER = 'Ledger Test '

/** Negocios del seed e2e: mundo compartido, NUNCA se borran. */
const NEGOCIOS_SEED = [
  'e2e00000-0000-4000-8000-000000000010',
  'e2e00000-0000-4000-8000-0000000000b1',
]

/**
 * Usuarios de fixture. Nombres exclusivos de los helpers: los del seed e2e son
 * `Dueño E2E`, `Motorizado E2E`, etc., así que no pueden caer aquí por error.
 */
const USUARIOS_FIXTURE = [
  'Vecino Número Único',
  'Ledger Test Owner',
  'Ledger Test Driver',
  'Test Business Owner',
  'Test Admin',
  // contraentrega-delivery-history: crea un cliente por caso porque necesita
  // gente SIN historial, y los del seed acumulan `delivered` para siempre.
  // Faltaba aquí y se colaba por partida doble: su `afterAll` borraba el
  // usuario de `auth` pero no el espejo de `public.users` —no hay FK entre las
  // dos—, así que dejaba una fila muerta por caso. 116 medidas el 2026-08-19.
  'Vecino Integración',
  // promo-free-delivery: crea una cuenta VERIFICADA por caso, y hasta 8 por
  // ronda en el test de concurrencia (5 rondas = 40 en un solo caso). Es el
  // fixture que más usuarios genera de toda la suite; sin barrerlo aquí, un
  // Ctrl-C en mitad de esa prueba deja decenas de cuentas por corrida.
  'Vecino Promo',
  // otp-dev-simulation: un vecino por corrida, con teléfono propio (el índice
  // único sobre el verificado impide reutilizar uno fijo). Su `customer_profiles`
  // cae por cascada con el usuario; `customer_otp_attempts` no tiene FK, pero el
  // simulacro no escribe ahí — solo lo haría un test que probara el tope real.
  'Vecino OTP',
  // order-reviews: un cliente por caso, porque `get_pending_review` mira el
  // historial de entregas del cliente y los del seed acumulan `delivered` para
  // siempre — con ellos, el pendiente de otra suite se colaría en estos casos.
  'Vecino Reseñas',
  // pickup: un cliente por caso, por lo mismo. Y además estos SÍ acaban con un
  // `delivered` a propósito —el caso que prueba que un recojo abre la
  // contraentrega—, así que reutilizar uno haría verde el caso siguiente por el
  // motivo equivocado.
  'Vecino Recojo',
  // courier-orders (Tindivo Entregas): un cliente y un motorizado por caso.
  // `courier_orders.customer_user_id`/`driver_id` son NO ACTION (sin cascade a
  // propósito, mismo motivo que `orders`), así que hay que vaciar la tabla
  // ANTES de que el paso 5 intente borrar a estos usuarios o el DELETE falla y
  // tumba el barrido entero.
  'Vecino Entregas',
  'Motorizado Entregas Test',
  // openapi-conformance: un cliente por corrida. Sus pedidos cuelgan del
  // negocio e2e (que no se borra) y llevan su propio teléfono, así que no caen
  // ni por el paso 2 ni por el 3: los recoge el 4c, por `customer_user_id`.
  'Vecino Conformidad',
  // mv4b-customer-routes: un cliente por caso (direcciones, términos y pedidos
  // propios). Las direcciones y los términos caen por cascada con el usuario;
  // los pedidos y las entregas, por los pasos 4b y 4c.
  'Vecino MV4b',
  // account-deletion: un cliente por caso. Tras borrarse queda de lápida sin
  // nombre (su propio afterAll la quita); esto cubre la corrida que muere antes.
  'Vecino Borrado',
  // one-active-order-race: un cliente por ronda, porque cada ronda deja un pedido activo.
  'Vecino Doble Envío',
  // confirmed-total: un cliente por caso. Sus pedidos caen por el 4c.
  'Vecino Total',
]

/**
 * Prefijo de teléfono de los clientes de `promo-free-delivery`.
 *
 * No pueden usar `TELEFONOS_FIXTURE`: el índice único por teléfono verificado
 * es justo lo que esa suite prueba, así que cada cliente necesita un número
 * propio. Y sus pedidos cuelgan de los negocios del SEED, que no se borran, así
 * que no caen por el paso 1.
 *
 * Importa el ORDEN: `orders.customer_user_id` es NO ACTION, así que si estos
 * pedidos siguen vivos cuando el paso 5 intenta borrar a 'Vecino Promo', el
 * DELETE falla y tumba el barrido entero —y con él toda la suite, con un error
 * que apunta a `users` y no a aquí.
 */
const PREFIJO_TELEFONO_PROMO = '+51998'

/**
 * Prefijo de los pedidos manuales de `manual-order-edit`.
 *
 * Sin `+51` a propósito: `create_business_manual_order` normaliza el teléfono a
 * nueve dígitos (`^9\d{8}$`), así que los `TELEFONOS_FIXTURE` con prefijo país
 * ni siquiera pasarían su validación.
 *
 * Esos pedidos cuelgan del negocio del SEED, que no se borra, así que no caen
 * por el paso 1 ni por el 3.
 */
const PREFIJO_TELEFONO_EDICION = '987654'

/** PostgREST mete los `.in()` en la URL: con miles de UUID revienta con un 414. */
const LOTE = 200

async function enLotes<T>(ids: string[], fn: (lote: string[]) => Promise<T>): Promise<void> {
  for (let i = 0; i < ids.length; i += LOTE) await fn(ids.slice(i, i + LOTE))
}

interface Barrido {
  negocios: number
  usuarios: number
  pedidos: number
  ciclos: number
  eventos: number
  promoApagada: boolean
}

async function barrer(): Promise<Barrido> {
  // 0. Artículos de prueba de Tindivo Store (store.integration.test.ts). Sus
  //    fotos y eventos caen por cascada / set null. Se identifican por el prefijo
  //    del título, que ningún artículo real lleva.
  {
    // biome-ignore lint/suspicious/noExplicitAny: las tablas de Store aún no están en database.types.ts
    const { error } = await (db as any)
      .from('store_products')
      .delete()
      .like('title', 'ZZ Test Store%')
    if (error) throw new Error(`barrido: borrar store_products falló: ${error.message}`)
  }

  // 0b. Referencias del mapa y comercios del directorio de prueba
  //     (mv4a-customer-routes.integration.test.ts). Sin FK que los retenga;
  //     se identifican por el prefijo del nombre.
  {
    const { error: lmErr } = await db.from('map_landmarks').delete().like('name', 'ZZ Test MV4a%')
    if (lmErr) throw new Error(`barrido: borrar map_landmarks falló: ${lmErr.message}`)
    const { error: dbErr } = await db
      .from('directory_businesses')
      .delete()
      .like('name', 'ZZ Test MV4a%')
    if (dbErr) throw new Error(`barrido: borrar directory_businesses falló: ${dbErr.message}`)
  }

  // 0c. Lo que deja una corrida muerta de mv4b-customer-routes: la zona lejana
  //     de prueba (cobraría la tarifa lejana a todos los pines) y el envío
  //     gratis puesto a mano en el pollo del seed.
  {
    const { error: zErr } = await db.from('delivery_zones').delete().like('name', 'ZZ Test MV4b%')
    if (zErr) throw new Error(`barrido: borrar delivery_zones falló: ${zErr.message}`)
    const { error: fdErr } = await db
      .from('menu_items')
      .update({ free_delivery_until: null })
      .eq('id', 'e2e00000-0000-4000-8000-000000000031')
      .eq('free_delivery_until', '2099-12-31')
    if (fdErr) throw new Error(`barrido: restaurar el pollo falló: ${fdErr.message}`)
  }

  // 1. Negocios de fixture (por nombre exacto o por el prefijo del ledger).
  //
  // El filtro se hace en JS, no con `.or()` de PostgREST: los nombres llevan
  // paréntesis y espacios (`La Florencia (cash test)`), y dentro de un `or=(…)`
  // PostgREST los interpreta como sintaxis, no como texto — el filtro no casaba
  // NADA y el barrido se creía limpio mientras la basura seguía ahí. En una
  // base local `businesses` tiene decenas de filas: traerlas todas no cuesta.
  const { data: negocios, error: negErr } = await db.from('businesses').select('id, name')
  if (negErr) throw new Error(`barrido: leer businesses falló: ${negErr.message}`)
  const bizIds = (negocios ?? [])
    .filter((b) => NEGOCIOS_FIXTURE.includes(b.name) || b.name.startsWith(PREFIJO_LEDGER))
    .map((b) => b.id)

  if (bizIds.length > 0) {
    // 2. Sus pedidos, para poder soltar lo que cuelga de ellos sin FK que lo ate.
    const orderIds: string[] = []
    await enLotes(bizIds, async (lote) => {
      const { data } = await db.from('orders').select('id').in('business_id', lote)
      for (const o of data ?? []) orderIds.push(o.id)
    })

    // `domain_events` referencia el pedido por `aggregate_id` y SIN foreign key:
    // no cae por cascada, hay que borrarlo a mano o quedan eventos huérfanos.
    await enLotes(orderIds, async (lote) => {
      const { error } = await db.from('domain_events').delete().in('aggregate_id', lote)
      if (error) throw new Error(`barrido: borrar domain_events falló: ${error.message}`)
    })

    // FKs hacia `businesses` sin cascada (NO ACTION): bloquean el DELETE si quedan.
    await enLotes(bizIds, async (lote) => {
      for (const tabla of [
        'business_charges',
        'restaurant_payments',
        'cash_settlements',
        'orders',
      ] as const) {
        const { error } = await db.from(tabla).delete().in('business_id', lote)
        if (error) throw new Error(`barrido: borrar ${tabla} falló: ${error.message}`)
      }
      const { error } = await db.from('businesses').delete().in('id', lote)
      if (error) throw new Error(`barrido: borrar businesses falló: ${error.message}`)
    })
  }

  // 3. Pedidos de fixture colgados de los negocios del seed. No se van con el
  //    negocio (ese no se borra), así que van por su teléfono. Es la fuga más
  //    grande de las tres: 159 pedidos medidos el 2026-08-11, y son los que
  //    llenaban la bandeja del motorizado de códigos que no reconocía.
  const { data: pedidos, error: pedErr } = await db
    .from('orders')
    .select('id')
    .in('business_id', NEGOCIOS_SEED)
    .in('customer_phone', TELEFONOS_FIXTURE)
  if (pedErr) throw new Error(`barrido: leer orders de fixture falló: ${pedErr.message}`)

  // Los de la promo van por prefijo, no por lista: cada cliente lleva su propio
  // número. Se buscan en TODA la tabla, no solo en los negocios del seed: el
  // test de concurrencia reparte entre los dos negocios e2e.
  const { data: pedidosPromo, error: promoErr } = await db
    .from('orders')
    .select('id')
    .like('customer_phone', `${PREFIJO_TELEFONO_PROMO}%`)
  if (promoErr) throw new Error(`barrido: leer orders de promo falló: ${promoErr.message}`)

  const { data: pedidosEdicion, error: edErr } = await db
    .from('orders')
    .select('id')
    .like('customer_phone', `${PREFIJO_TELEFONO_EDICION}%`)
  if (edErr) throw new Error(`barrido: leer orders de edición falló: ${edErr.message}`)

  const huerfanos = [
    ...new Set(
      [...(pedidos ?? []), ...(pedidosPromo ?? []), ...(pedidosEdicion ?? [])].map((o) => o.id),
    ),
  ]

  // El directorio que dejaron esos manuales. No cuelga del pedido —sobrevive a
  // su borrado a propósito, es memoria del pueblo— así que hay que barrerlo
  // aparte o cada corrida deja direcciones de prueba que luego dan confianza de
  // contraentrega a teléfonos inventados (0182).
  const { error: dirErr } = await db
    .from('address_directory')
    .delete()
    .like('phone', `${PREFIJO_TELEFONO_EDICION}%`)
  if (dirErr) throw new Error(`barrido: borrar address_directory falló: ${dirErr.message}`)

  await enLotes(huerfanos, async (lote) => {
    // `business_charges` sujeta el pedido con una FK sin cascada, y
    // `domain_events` lo referencia sin FK ninguna: los dos, a mano.
    // `promo_redemptions` sí cae por cascada al borrar el pedido (0187), pero
    // se borra explícitamente por el mismo motivo que las otras: no depender de
    // que la cascada siga ahí.
    for (const [tabla, col] of [
      ['promo_redemptions', 'order_id'],
      ['business_charges', 'order_id'],
      ['domain_events', 'aggregate_id'],
      ['order_event_log', 'order_id'],
      ['orders', 'id'],
    ] as const) {
      const { error } = await db.from(tabla).delete().in(col, lote)
      if (error) throw new Error(`barrido: borrar ${tabla} falló: ${error.message}`)
    }
  })

  // 4. Ciclos de caja que se quedaron sin pedidos.
  //
  // `create_cash_settlement` corre de verdad en los tests de efectivo y deja su
  // fila en los negocios del seed, que no se borran. Al llevarse sus pedidos el
  // paso anterior, el ciclo queda vacío — y un ciclo vacío no es una fila
  // inerte: la pantalla de efectivo lo pinta como una tarjeta "Por confirmar
  // ahora" pidiéndole a la cajera que cuente un fajo que no existe. Medidos 11
  // tras una sola corrida de la suite.
  const { data: ciclos, error: cicErr } = await db
    .from('cash_settlements')
    .select('id')
    .in('business_id', NEGOCIOS_SEED)
  if (cicErr) throw new Error(`barrido: leer cash_settlements falló: ${cicErr.message}`)

  const { data: conPedidos, error: cpErr } = await db
    .from('orders')
    .select('cash_settlement_id')
    .in('business_id', NEGOCIOS_SEED)
    .not('cash_settlement_id', 'is', null)
  if (cpErr) throw new Error(`barrido: leer orders liquidados falló: ${cpErr.message}`)
  const vivos = new Set((conPedidos ?? []).map((o) => o.cash_settlement_id))

  const vacios = (ciclos ?? []).map((c) => c.id).filter((id) => !vivos.has(id))
  await enLotes(vacios, async (lote) => {
    for (const [tabla, col] of [
      ['domain_events', 'aggregate_id'],
      ['cash_settlements', 'id'],
    ] as const) {
      const { error } = await db.from(tabla).delete().in(col, lote)
      if (error) throw new Error(`barrido: borrar ${tabla} falló: ${error.message}`)
    }
  })

  // 5. Los usuarios. `drivers`, `user_roles` y compañía caen por ON DELETE CASCADE.
  const { data: usuarios, error: usrErr } = await db
    .from('users')
    .select('id')
    .in('full_name', USUARIOS_FIXTURE)
  if (usrErr) throw new Error(`barrido: leer users falló: ${usrErr.message}`)
  const userIds = (usuarios ?? []).map((u) => u.id)

  // 4b. `courier_orders` de esos mismos usuarios (cliente O motorizado) — antes
  // de borrarlos, por la misma razón NO ACTION que el paso 3. `courier_order_events`
  // cae por cascada al borrar la solicitud (FK con ON DELETE CASCADE, 0232).
  if (userIds.length > 0) {
    const { data: drvs, error: drvErr } = await db
      .from('drivers')
      .select('id')
      .in('user_id', userIds)
    if (drvErr) throw new Error(`barrido: leer drivers falló: ${drvErr.message}`)
    const driverIds = (drvs ?? []).map((d) => d.id)

    await enLotes(userIds, async (lote) => {
      const { error } = await db.from('courier_orders').delete().in('customer_user_id', lote)
      if (error) throw new Error(`barrido: borrar courier_orders (cliente) falló: ${error.message}`)
    })
    if (driverIds.length > 0) {
      await enLotes(driverIds, async (lote) => {
        const { error } = await db.from('courier_orders').delete().in('driver_id', lote)
        if (error)
          throw new Error(`barrido: borrar courier_orders (motorizado) falló: ${error.message}`)
      })
    }

    // 4c. Lo que un cliente de fixture deja en los negocios del SEED con un
    // teléfono que no está en `TELEFONOS_FIXTURE`: sus pedidos, y las
    // apelaciones que abrió. Las dos sujetan al usuario con NO ACTION
    // (`orders.customer_user_id`, `reports.created_by`), así que sin este paso
    // el borrado de usuarios de abajo falla y tumba el barrido entero.
    await enLotes(userIds, async (lote) => {
      const { error } = await db.from('reports').delete().in('created_by', lote)
      if (error) throw new Error(`barrido: borrar reports (cliente) falló: ${error.message}`)
    })
    const pedidosCliente: string[] = []
    await enLotes(userIds, async (lote) => {
      const { data, error } = await db.from('orders').select('id').in('customer_user_id', lote)
      if (error) throw new Error(`barrido: leer orders (cliente) falló: ${error.message}`)
      pedidosCliente.push(...(data ?? []).map((o) => o.id))
    })
    await enLotes(pedidosCliente, async (lote) => {
      for (const [tabla, col] of [
        ['business_charges', 'order_id'],
        ['domain_events', 'aggregate_id'],
        ['orders', 'id'],
      ] as const) {
        const { error } = await db.from(tabla).delete().in(col, lote)
        if (error) throw new Error(`barrido: borrar ${tabla} (cliente) falló: ${error.message}`)
      }
    })
  }

  await enLotes(userIds, async (lote) => {
    await cleanupPhoneSecurityFixtures(db, lote)
    const { error } = await db.from('users').delete().in('id', lote)
    if (error) throw new Error(`barrido: borrar users falló: ${error.message}`)
  })
  // `public.users` NO tiene foreign key a `auth.users`: borrar una deja la otra
  // colgando, y el siguiente `createUser` con ese email choca. Van las dos.
  // Un fallo aquí NO tumba la suite: los usuarios de fixture que se insertaron
  // solo en `public.users` (los de una purga manual, sin par en auth) darían
  // "User not found" y no hay nada que arreglar.
  for (const id of userIds) await db.auth.admin.deleteUser(id)

  // 6. Eventos de pedidos que ya no existen.
  //
  // `domain_events` apunta al agregado por `aggregate_id` y SIN foreign key, así
  // que cualquier borrado de pedidos que no lo contemple —el `afterEach` de un
  // test, una purga a mano— deja el evento vivo para siempre. No es inerte:
  // nace con `published_at NULL`, o sea que el outbox lo seguirá tomando como
  // pendiente de publicar.
  //
  // Se acota a `aggregate_type = 'order'`: los demás agregados
  // (`cash_settlement`) tienen su propio ciclo de vida y no se tocan aquí.
  const { data: eventos, error: evErr } = await db
    .from('domain_events')
    .select('id, aggregate_id')
    .eq('aggregate_type', 'order')
  if (evErr) throw new Error(`barrido: leer domain_events falló: ${evErr.message}`)

  const { data: pedidosVivos, error: pvErr } = await db.from('orders').select('id')
  if (pvErr) throw new Error(`barrido: leer orders vivos falló: ${pvErr.message}`)
  const idsVivos = new Set((pedidosVivos ?? []).map((o) => o.id))

  const eventosHuerfanos = (eventos ?? [])
    .filter((e) => !idsVivos.has(e.aggregate_id))
    .map((e) => e.id)

  await enLotes(eventosHuerfanos, async (lote) => {
    const { error } = await db.from('domain_events').delete().in('id', lote)
    if (error) throw new Error(`barrido: borrar domain_events huérfanos falló: ${error.message}`)
  })

  // 7. La promo de envío gratis, APAGADA.
  //
  // La 0187 siembra `promo_free_delivery` con `active: true` y la ventana del
  // lanzamiento (25-28 ago 2026), porque eso es lo que tiene que ir a
  // producción. El efecto colateral en local es que, DENTRO de esa ventana,
  // todo pedido de cliente que cree cualquier suite sale con `delivery_fee = 0`
  // — y los tests que afirman una tarifa (`delivery-zones`, los de efectivo,
  // los del ledger) se caen por un motivo que no tiene nada que ver con ellos.
  //
  // Peor: sería INTERMITENTE. Fuera de la ventana la suite entera pasa, así que
  // el 29 de agosto el problema desaparece solo y nadie entiende qué pasó.
  //
  // El estado compartido lo fija la suite, igual que con los negocios y los
  // pedidos de arriba. Quien quiera la promo encendida la enciende en su propio
  // test — es lo que hace `promo-free-delivery.integration.test.ts`.
  const { data: promo } = await db
    .from('app_settings')
    .select('value')
    .eq('key', 'promo_free_delivery')
    .maybeSingle()
  let promoApagada = false
  if (promo?.value && (promo.value as { active?: boolean }).active === true) {
    const { error } = await db
      .from('app_settings')
      .update({ value: { ...(promo.value as object), active: false } })
      .eq('key', 'promo_free_delivery')
    if (error) throw new Error(`barrido: apagar la promo falló: ${error.message}`)
    promoApagada = true
  }

  return {
    negocios: bizIds.length,
    usuarios: userIds.length,
    pedidos: huerfanos.length,
    ciclos: vacios.length,
    eventos: eventosHuerfanos.length,
    promoApagada,
  }
}

async function barrerYReportar(momento: 'antes' | 'después'): Promise<void> {
  const { negocios, usuarios, pedidos, ciclos, eventos, promoApagada } = await barrer()
  if (negocios > 0 || usuarios > 0 || pedidos > 0 || ciclos > 0 || eventos > 0) {
    console.log(
      `🧹 [${momento}] restos de test borrados: ${negocios} negocios, ` +
        `${usuarios} usuarios, ${pedidos} pedidos, ${ciclos} ciclos de caja, ` +
        `${eventos} eventos huérfanos`,
    )
  }
  if (promoApagada) {
    console.log(
      `🎟️  [${momento}] promo de envío gratis APAGADA en la base local. ` +
        `Para verla en la app: app_settings.promo_free_delivery -> active: true.`,
    )
  }
}

/**
 * El barrido borra de la base compartida: solo corre si ESTA corrida va a
 * ejecutar tests de integración, y entonces exige el candado. Una corrida solo
 * de unitarios (sin base) ni lo pide ni barre.
 */
async function hayIntegracion(project: TestProject): Promise<boolean> {
  const vitest = project.vitest as unknown as {
    filenamePattern?: string[]
    specifications: { getRelevantTestSpecifications(f?: string[]): Promise<{ moduleId: string }[]> }
  }
  const specs = await vitest.specifications.getRelevantTestSpecifications(vitest.filenamePattern)
  return specs.some((s) => /\.(integration|redis)\.test\.ts$/.test(s.moduleId))
}

let barre = false

export async function setup(project: TestProject): Promise<void> {
  barre = await hayIntegracion(project)
  if (!barre) return
  try {
    assertDbLock()
  } catch (error) {
    barre = false // sin candado tampoco hay teardown que barra
    throw error
  }
  ;({ localClient: db, TELEFONOS_FIXTURE } = await import('./lib/__tests__/helpers/local-db.ts'))
  await barrerYReportar('antes')
}

export async function teardown(): Promise<void> {
  if (!barre) return
  assertDbLock()
  await barrerYReportar('después')
}
