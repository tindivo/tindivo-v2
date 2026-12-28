import {
  AuthApiError,
  type AuthError,
  AuthRetryableFetchError,
  isAuthRetryableFetchError,
} from '@supabase/supabase-js'

/**
 * Lo mínimo que `signOutLocal` necesita del cliente, tipado por estructura.
 *
 * No se pide `SupabaseClient<Database>` a propósito: los frontends construyen
 * su cliente con `createBrowserClient` de `@supabase/ssr` y `apps/api` con
 * `createClient` de `@supabase/supabase-js`. Exigir la clase concreta obligaría
 * a este paquete a depender de las dos y a casar sus genéricos, sin ganar nada:
 * aquí solo se llama a `auth.signOut`.
 */
export interface SignOutCapableClient {
  auth: {
    signOut(options?: {
      scope?: 'global' | 'local' | 'others'
    }): Promise<{ error: AuthError | null }>
  }
}

/** Qué cuenta pidió la última salida de cada cliente. La lee `session-guard.ts` antes de revocar nada. */
const leaving = new WeakMap<object, string | undefined>()

export function accountLeaving(client: object): string | undefined {
  return leaving.get(client)
}

/** De quién es, sin red, la sesión guardada (`null` si no hay). Lo pone la fábrica del cliente del navegador. */
type ReadSaved = () => { account?: string } | null
const savedSession = new WeakMap<object, ReadSaved>()

export function watchSession(client: object, read: ReadSaved): void {
  savedSession.set(client, read)
}

/**
 * De qué cuenta es la sesión guardada en este navegador, AHORA y sin esperar: para fijar quién empieza una salida antes
 * de la primera espera. `null` si no hay ninguna.
 */
export function savedAccount(client: object): string | null {
  return savedSession.get(client)?.()?.account ?? null
}

/** Perder el candado de auth-js no para lo que estaba en marcha: la sesión se puede cerrar después. */
const LOCK_LOST = 409

/** A qué clientes les confirmó el servidor el último cierre en todos los dispositivos. Lo apunta `session-guard.ts`. */
const revokedEverywhere = new WeakSet<object>()

export function confirmRevokedEverywhere(client: object): void {
  revokedEverywhere.add(client)
}

/**
 * Sale quien pulsó, o quien tenía la sesión al llamar: se fija antes de la primera espera, porque durante una renovación
 * puede entrar otra cuenta. Si no había nadie, nadie sale (`''` no es ninguna cuenta).
 *
 * Si auth-js dice que cerró y queda una sesión guardada, es un error, no un cierre (CAX-B-007): `session-guard.ts` no
 * dejó borrar la de quien entró entretanto, o no pudo borrar la de quien sale porque otra pestaña está congelada.
 *
 * Y se calla el 401, 403 o 404 de `/logout`, y ni lo llama si no hay sesión: contesta sin error y borra la de aquí. Para
 * «este dispositivo» eso es haber salido; para «todos» no prueba nada, así que manda la respuesta HTTP (CAX-D-014).
 */
async function signOut(
  client: SignOutCapableClient,
  scope: 'local' | 'global',
  account: string | null,
): Promise<{ error: AuthError | null }> {
  const saved = savedSession.get(client)
  leaving.set(client, account ?? (saved && (saved() ?? { account: '' }).account))
  revokedEverywhere.delete(client)
  const result = await client.auth.signOut({ scope }).catch((error: unknown) => {
    // Otra pestaña se cansó de esperar y le quitó el candado a auth-js, que lanza en vez de devolver.
    const lost = (error as { isAcquireTimeout?: boolean; message: string } | null)?.isAcquireTimeout
    if (lost) return { error: new AuthRetryableFetchError((error as Error).message, LOCK_LOST) }
    throw error
  })
  if (result.error || !saved) return result
  const left = saved()
  if (left) {
    if (left.account === leaving.get(client)) {
      return { error: new AuthRetryableFetchError('La sesión de aquí no se pudo borrar', 503) }
    }
    const error = new AuthApiError('Otra sesión entró en este navegador', 409, 'session_replaced')
    return { error }
  }
  if (scope === 'global' && !revokedEverywhere.has(client)) {
    const message = 'El servidor no confirmó el cierre en los demás dispositivos'
    return { error: new AuthApiError(message, 409, 'global_sign_out_unconfirmed') }
  }
  return result
}

/**
 * Cierra la sesión SOLO en este dispositivo. Es la única forma de cerrar sesión
 * en Tindivo: `[RNF-SEC-01]`, `[HU-X-005]`.
 *
 * `supabase.auth.signOut()` a secas usa `scope: 'global'`, que revoca TODOS los
 * refresh tokens del usuario contra el servidor de auth. Con eso, un motorizado
 * que cierra sesión en el móvil se cae también del navegador del local — que es
 * justo el bug que este helper existe para no repetir.
 *
 * Y el scope es por USUARIO, no por app: como Tindivo es multi-rol desde el día
 * 1, un global le tiraría además la sesión de cliente al mismo tiempo.
 *
 * Devuelve el error en lugar de lanzarlo, igual que supabase-js. OJO: con error
 * (sin red, 5xx) la sesión local NO se borra (medido con auth-js 2.106.2); con un
 * refresh inválido hay error y además se borra. Quien
 * llama tiene que mirar `error` antes de dar la sesión por cerrada.
 *
 * `account` es quien pulsó, fijado antes de la primera espera de quien llama. Es obligatorio para que nadie se lo calle:
 * `null` es «no se sabe», y entonces sale quien tenía la sesión al llamar. Si al tocarle el turno la sesión ya es de
 * otra cuenta, o si otra entra mientras responde el servidor, devuelve error y NO borra la sesión que hay
 * (`session-guard.ts`, CAX-D-008).
 */
export async function signOutLocal(
  client: SignOutCapableClient,
  account: string | null,
): Promise<{ error: AuthError | null }> {
  return signOut(client, 'local', account)
}

/** Lo de `SignOutCapableClient` más leer la sesión, para saber si de verdad quedó cerrada. */
export interface CloseSessionCapableClient extends SignOutCapableClient {
  auth: SignOutCapableClient['auth'] & {
    getSession(): Promise<{
      data: { session: { user: { id: string } } | null }
      error: unknown
    }>
  }
}

/**
 * `signOutLocal` con la respuesta que le sirve a un botón: `ok` si ya no hay sesión en este dispositivo, `error` si
 * quien pulsó sigue dentro, `stale` si la sesión que hay ya es de otra cuenta que `account`.
 *
 * Con un refresh inválido auth-js devuelve error Y borra la sesión: eso es `ok`, no «no se pudo cerrar». Se relee la
 * sesión solo si el fallo no es de red: sin red la conserva siempre, y releer sumaría otros 25 s de espera. Si otra
 * pestaña le quitó el candado a auth-js también se relee: espera a que termine lo que estaba en marcha.
 */
export async function closeLocalSession(
  client: CloseSessionCapableClient,
  account: string | null,
): Promise<'ok' | 'error' | 'stale'> {
  try {
    const { error } = await signOutLocal(client, account)
    if (!error) return 'ok'
    if (isAuthRetryableFetchError(error) && error.status !== LOCK_LOST) return 'error'
  } catch {
    // Se decide abajo, leyendo si la sesión sigue ahí.
  }
  try {
    const { data, error } = await client.auth.getSession()
    if (error) return 'error'
    if (!data.session) return 'ok'
    return account !== null && data.session.user.id !== account ? 'stale' : 'error'
  } catch {
    return 'error'
  }
}

/**
 * Cierra la sesión en TODOS los dispositivos del usuario, este incluido.
 *
 * Es la contrapartida de `signOutLocal`, y existe porque el logout por
 * dispositivo deja un hueco: quien pierde el móvil ya no tiene forma de cortar
 * el acceso. Aquí el scope global es la función, no un descuido.
 *
 * Vive en el mismo módulo que `signOutLocal` a propósito: son las dos únicas
 * salidas de sesión del producto, y tenerlas juntas obliga a elegir entre ellas
 * en vez de escribir un `signOut()` a secas. `pnpm check:auth` prohíbe el resto.
 *
 * NO es lo que debe hacer un botón de «cerrar sesión»: eso es `signOutLocal`.
 * Este va detrás de una acción explícita y con confirmación, porque echa al
 * usuario de dispositivos que no tiene delante. `account`, como en `signOutLocal`.
 *
 * Sin error, el servidor los cerró todos. Con `global_sign_out_unconfirmed`, de ESTE dispositivo ya se salió, pero los
 * demás pueden seguir abiertos: hay que entrar otra vez para volver a pedirlo. Esto solo lo sabe el cliente de
 * `createTindivoBrowserClient`; con otro, vale lo que diga auth-js.
 */
export async function signOutEverywhere(
  client: SignOutCapableClient,
  account: string | null,
): Promise<{ error: AuthError | null }> {
  return signOut(client, 'global', account)
}
