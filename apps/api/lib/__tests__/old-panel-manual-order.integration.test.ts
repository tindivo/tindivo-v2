/**
 * Una pestaña del panel de negocios abierta desde antes del despliegue no duplica pedidos contra la API nueva
 * (CAX-B-004, Codex, versión final, lote B).
 *
 * El panel de 66658c34 genera otra clave y REENVÍA SOLO cuando la respuesta es `idempotency_conflict`, o un 409 cuyo
 * texto menciona «idempotency». Con la API nueva, que sí lee la clave, eso crea un segundo pedido que la cajera no pidió.
 *
 * CÓMO: corre el código real de aquel panel (copiado sin tocar en `fixtures/panel-66658c34/`), con el cliente HTTP real
 * de `packages/api-client`, contra el handler real y la base local. Solo se sustituyen React, la navegación, el tablero
 * y el sonido.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import ts from 'typescript'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as apiClient from '../../../../packages/api-client/src/index'

const LOCAL_URL = 'http://127.0.0.1:54321'
const LOCAL_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'
const LOCAL_SERVICE_ROLE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'
process.env.NEXT_PUBLIC_SUPABASE_URL ??= LOCAL_URL
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= LOCAL_ANON_KEY
process.env.SUPABASE_SERVICE_ROLE_KEY ??= LOCAL_SERVICE_ROLE_KEY

import { POST } from '../../app/api/v1/business/orders/route'
import { E2E as FIXTURES } from '../../scripts/e2e-fixtures'
import { localClient as db } from './helpers/local-db'

const PANEL = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/panel-66658c34')
const API = 'http://api.local/api/v1'
/** Prefijo que barre `PREFIJO_TELEFONO_EDICION` del globalSetup. */
const TEL = '987654795'

const guardado = new Map<string, string>()
const pantalla = { error: null as string | null, navegoA: null as string | null }
/** Claves de cada envío que salió del panel. */
let envios: string[] = []
let perderRespuesta = false
/** El próximo envío lo atiende la API de 66658c34: crea el pedido y no guarda la clave (CAX-B-006). */
let apiVieja = false
let token = ''
/** Otra sesión de la misma cuenta: el mismo panel antiguo en la segunda caja. */
let tokenCaja2 = ''

const requireReal = createRequire(import.meta.url)

/** Compila un archivo de aquel panel y lo ejecuta con estos módulos en lugar de los suyos. */
function cargar<T>(archivo: string, modulos: Record<string, unknown>): T {
  const { outputText } = ts.transpileModule(readFileSync(join(PANEL, archivo), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const mod = { exports: {} as T }
  const pedir = (id: string) => {
    if (id in modulos) return modulos[id]
    return requireReal(id)
  }
  new Function('require', 'module', 'exports', outputText)(pedir, mod, mod.exports)
  return mod.exports
}

const PEDIDO = {
  prep: 20,
  name: 'Vecino Pestana Vieja',
  phone: TEL,
  reference: 'Porton verde frente al parque',
  payment: 'pending_cash',
  amount: '30',
  paysWith: '',
  walletPart: '',
  cashPart: '',
  band: 'near',
  addressDirectoryId: null,
}

/** El hook de 66658c34. React no hace falta: `useState` escribe en `pantalla` y `useRef` es un objeto. */
function panelAntiguo(sesion = token) {
  const api = apiClient.createApiClient({ baseUrl: API, getAccessToken: () => sesion })
  const format = cargar('format.ts.txt', { '@tindivo/api-client': apiClient })
  const { useCreateOrder } = cargar<{
    useCreateOrder: () => { submit: (p: typeof PEDIDO, ok: boolean) => Promise<void> }
  }>('use-create-order.ts.txt', {
    react: {
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [
        v,
        (x: unknown) => {
          if (typeof x !== 'boolean') pantalla.error = x as string | null
        },
      ],
    },
    'next/navigation': {
      useRouter: () => ({
        replace: (a: string) => {
          pantalla.navegoA = a
        },
      }),
    },
    '@tindivo/api-client': apiClient,
    '@/components/dashboard/chrome': { useDashboard: () => ({ refetchOrders: async () => {} }) },
    '@/lib/api': { api },
    '@/lib/sound': { createKitchenSoundTrigger: () => () => {} },
    '../lib/format': format,
  })
  return useCreateOrder()
}

async function pedidosEnBase() {
  const { data, error } = await db.from('orders').select('id,status').eq('customer_phone', TEL)
  if (error) throw new Error(error.message)
  return data
}

beforeAll(async () => {
  const anon = createClient(LOCAL_URL, LOCAL_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const entrar = async () => {
    const { data, error } = await anon.auth.signInWithPassword({
      email: FIXTURES.BUSINESS_EMAIL,
      password: FIXTURES.PASSWORD,
    })
    if (error || !data.session) throw new Error(`login: ${error?.message}`)
    return data.session.access_token
  }
  token = await entrar()
  tokenCaja2 = await entrar()
})

beforeEach(() => {
  guardado.clear()
  envios = []
  perderRespuesta = false
  apiVieja = false
  pantalla.error = null
  pantalla.navegoA = null
  vi.stubGlobal('window', {})
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => guardado.get(k) ?? null,
    setItem: (k: string, v: string) => guardado.set(k, v),
    removeItem: (k: string) => guardado.delete(k),
  })
  // Lo que va a la API entra al handler real; lo demás (Supabase local) sale a la red.
  const red = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (typeof url !== 'string' || !url.startsWith(API)) return red(url, init)
    envios.push(new Headers(init?.headers).get('idempotency-key') ?? '')
    const { signal: _s, credentials: _c, ...resto } = init ?? {}
    if (apiVieja) {
      apiVieja = false
      const b = JSON.parse(String(init?.body))
      const { error } = await db.rpc('create_business_manual_order', {
        p_business_user_id: FIXTURES.BUSINESS_USER_ID,
        p_delivery_method: b.deliveryMethod,
        p_payment_intent: b.paymentIntent,
        p_customer_name: b.customerName,
        p_customer_phone: b.customerPhone,
        p_total_amount: b.totalAmount,
        p_prep_time_minutes: b.prepTimeMinutes,
        p_delivery_reference: b.deliveryReference,
        p_delivery_distance_band: b.deliveryDistanceBand,
      })
      if (error) throw new Error(error.message)
      throw new TypeError('fetch failed')
    }
    const res = await POST(new Request(url, resto))
    if (perderRespuesta) {
      perderRespuesta = false
      throw new TypeError('fetch failed')
    }
    return res
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const { id } of await pedidosEnBase()) {
    await db.from('domain_events').delete().eq('aggregate_id', id)
    await db.from('order_event_log').delete().eq('order_id', id)
    await db.from('creation_idempotency').delete().eq('resource_id', id)
    await db.from('orders').delete().eq('id', id)
  }
  await db.from('address_directory').delete().eq('phone', TEL)
  const usadas = envios.filter(Boolean)
  if (usadas.length) await db.from('creation_idempotency').delete().in('key', usadas)
})

const AVISO = /envío anterior ya quedó registrado.*Pedidos/

describe('el panel de 66658c34 contra la API nueva', () => {
  it('se pierde la respuesta, la cajera corrige el total y reintenta: un pedido y un aviso, sin reenvío solo', async () => {
    const { submit } = panelAntiguo()
    perderRespuesta = true
    await submit(PEDIDO, true)
    expect(await pedidosEnBase()).toHaveLength(1)
    expect(pantalla.error).toMatch(/conexión/)

    await submit({ ...PEDIDO, amount: '35' }, true)

    expect(await pedidosEnBase(), 'el panel antiguo reenvió solo').toHaveLength(1)
    expect(envios).toHaveLength(2)
    expect(envios[1]).toBe(envios[0])
    expect(pantalla.error).toMatch(AVISO)
    expect(pantalla.navegoA).toBeNull()

    // Si de verdad es otro pedido, la cajera lo decide tocando otra vez: no se queda atascada.
    await submit({ ...PEDIDO, amount: '35' }, true)
    expect(await pedidosEnBase()).toHaveLength(2)
    expect(pantalla.navegoA).toBe('/')
  })

  it('lo creó la API vieja y se perdió la respuesta: el reintento contra la nueva no lo duplica (CAX-B-006)', async () => {
    const { submit } = panelAntiguo()
    apiVieja = true
    await submit(PEDIDO, true)
    expect(await pedidosEnBase()).toHaveLength(1)
    expect(pantalla.error).toMatch(/conexión/)

    await submit(PEDIDO, true)
    expect(await pedidosEnBase(), 'se duplicó').toHaveLength(1)
    expect(envios, 'el panel antiguo reenvió solo').toHaveLength(2)
    expect(pantalla.error).toMatch(/Quizá ya registraste este pedido.*#\w{8} \(S\/ 30\)/)
    expect(pantalla.navegoA).toBeNull()

    await submit(PEDIDO, true)
    expect(await pedidosEnBase()).toHaveLength(2)
    expect(pantalla.navegoA).toBe('/')
  })

  it('dos cajas con el panel antiguo reintentan el mismo pedido: cada una recibe su aviso, y ninguna se queda sin poder crear (CAX-A-006)', async () => {
    const una = panelAntiguo()
    apiVieja = true
    await una.submit(PEDIDO, true)
    await una.submit(PEDIDO, true)
    expect(pantalla.error).toMatch(/Quizá ya registraste este pedido.*#\w{8} \(S\/ 30\)/)

    // La segunda caja no comparte la clave guardada de la primera.
    pantalla.error = null
    guardado.clear()
    const otra = panelAntiguo(tokenCaja2)
    await otra.submit(PEDIDO, true)
    expect(await pedidosEnBase(), 'creó por el aviso de la otra caja').toHaveLength(1)
    expect(pantalla.error).toMatch(/Quizá ya registraste este pedido.*#\w{8} \(S\/ 30\)/)

    await otra.submit(PEDIDO, true)
    expect(await pedidosEnBase()).toHaveLength(2)
    expect(pantalla.navegoA).toBe('/')
  })

  it('el pedido de aquella clave ya se canceló: tampoco reenvía solo', async () => {
    const { submit } = panelAntiguo()
    perderRespuesta = true
    await submit(PEDIDO, true)
    const [creado] = await pedidosEnBase()
    await db
      .from('orders')
      .update({ status: 'cancelled' })
      .eq('id', creado?.id as string)

    await submit(PEDIDO, true)

    expect(await pedidosEnBase()).toHaveLength(1)
    expect(envios).toHaveLength(2)
    expect(pantalla.error).toMatch(AVISO)
  })

  it('se pierde la respuesta y reintenta sin cambios: el mismo pedido', async () => {
    const { submit } = panelAntiguo()
    perderRespuesta = true
    await submit(PEDIDO, true)
    await submit(PEDIDO, true)

    expect(await pedidosEnBase()).toHaveLength(1)
    expect(pantalla.navegoA).toBe('/')
  })
})
