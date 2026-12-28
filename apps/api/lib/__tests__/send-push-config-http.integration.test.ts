/**
 * `send-push` con la configuración rota, servida en local con el web-push REAL (CAX-BS-002).
 *
 * `setVapidDetails` mete el valor de `VAPID_SUBJECT` en su mensaje: la respuesta 500 y el registro solo pueden decir qué
 * variable está mal. Como `send-push-http.integration.test.ts`, no corre en CI (allí no hay Edge Functions) y se salta con
 * un aviso. La configuración se lee al arrancar: cada caso necesita su propio `supabase functions serve`.
 *
 *   1. Un archivo de entorno sintético fuera del repo, con la variable del caso (abajo) y las demás válidas.
 *   2. supabase functions serve send-push --env-file <ruta>
 *   3. TINDIVO_EDGE_CONFIG_ROTA=<caso> pnpm db:lock run pnpm --filter @tindivo/api exec vitest run \
 *        lib/__tests__/send-push-config-http.integration.test.ts
 */
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const CASOS: Record<string, { variable: string; valor: string; detalle: string }> = {
  'correo-sin-mailto': {
    variable: 'VAPID_SUBJECT',
    valor: 'persona-sintetica@ejemplo.invalid',
    detalle: 'VAPID_SUBJECT no es una URL',
  },
  'sin-https': {
    variable: 'VAPID_SUBJECT',
    valor: 'http://persona-sintetica.invalid/51987654321',
    detalle: 'VAPID_SUBJECT no empieza por https: ni mailto:',
  },
  'publica-corta': {
    variable: 'VAPID_PUBLIC_KEY',
    valor: 'bGxhdmUtc2ludGV0aWNh',
    detalle: 'VAPID_PUBLIC_KEY no mide 65 bytes',
  },
  'privada-corta': {
    variable: 'VAPID_PRIVATE_KEY',
    valor: 'bGxhdmUtc2ludGV0aWNh',
    detalle: 'VAPID_PRIVATE_KEY no mide 32 bytes',
  },
}
const caso = process.env.TINDIVO_EDGE_CONFIG_ROTA ?? ''
if (!caso) {
  console.warn('[send-push-config-http] SALTADO: falta TINDIVO_EDGE_CONFIG_ROTA. Ver la cabecera.')
}

// Clave anónima del stack local de Supabase CLI: pública, está en su documentación.
const ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0'

describe.skipIf(!caso)(`configuración rota: ${caso}`, () => {
  it('500 con la variable y el defecto; su valor no sale en la respuesta ni en el registro', async () => {
    const esperado = CASOS[caso]
    if (!esperado) throw new Error(`Caso desconocido. Hay: ${Object.keys(CASOS).join(', ')}`)
    const res = await fetch('http://127.0.0.1:54321/functions/v1/send-push', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ANON_KEY}` },
      body: '{}',
    })
    const texto = await res.text()
    const detail = `setVapidDetails: ${esperado.detalle}`
    expect(res.status, texto).toBe(500)
    expect(JSON.parse(texto)).toEqual({ ok: false, error: 'config', detail })

    const logs = spawnSync('docker', ['logs', 'supabase_edge_runtime_zpnipajgwfthxhdtzhly'], {
      encoding: 'utf8',
    })
    const registro = `${logs.stdout}${logs.stderr}`
    // Que esté la línea prueba que se miró el registro de verdad.
    expect(registro).toContain(`config invalida: ${detail}`)
    expect(registro).not.toContain(esperado.valor)
  })
})
