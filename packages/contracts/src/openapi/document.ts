import { z } from 'zod'
import {
  API_ERROR_CODES,
  type ApiErrorCode,
  ERROR_CODE_STATUS,
  PROBLEM_REASONS,
  ProblemDetailsSchema,
} from '../errors'
import { OPERATIONS, type OperationSpec, type SuccessResponse } from './registry'
import { openEnum } from './schema-helpers'

/**
 * Construye el OpenAPI de `/api/v1` a partir de `OPERATIONS`.
 *
 * OpenAPI **3.0.3** y no 3.1: es la versión que mejor soportan hoy los
 * generadores de clientes de Swift y Kotlin, y Zod 4 la emite directamente
 * (`target: 'openapi-3.0'`). Las respuestas se convierten con `io: 'output'` y
 * las peticiones con `io: 'input'`: un `.default()` hace opcional el campo al
 * pedir y obligatorio al responder.
 */

type JsonSchema = Record<string, unknown>

/**
 * Zod pone `minimum/maximum` de ±2^53 a todo `.int()`. No dicen nada (JSON no
 * tiene enteros más grandes que sean seguros) y los generadores los convierten
 * en validaciones inútiles: se quitan.
 */
function stripSafeIntegerBounds(node: unknown): void {
  if (Array.isArray(node)) {
    for (const child of node) stripSafeIntegerBounds(child)
    return
  }
  if (node === null || typeof node !== 'object') return
  const obj = node as JsonSchema
  if (obj.minimum === Number.MIN_SAFE_INTEGER) delete obj.minimum
  if (obj.maximum === Number.MAX_SAFE_INTEGER) delete obj.maximum
  for (const child of Object.values(obj)) stripSafeIntegerBounds(child)
}

function toSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const json = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io,
    unrepresentable: 'any',
  }) as JsonSchema
  stripSafeIntegerBounds(json)
  return json
}

/**
 * Para el cliente, `code` es un enum ABIERTO: el plan añade códigos de razón
 * estables sin retirar los vigentes, y una app instalada no debe romperse al
 * recibir uno nuevo.
 */
const ProblemForClientsSchema = ProblemDetailsSchema.extend({
  type: z.string(),
  code: openEnum(API_ERROR_CODES),
  reason: openEnum(
    PROBLEM_REASONS,
    'Razón estable de un pedido rechazado (POST /customer/orders y /customer/checkout/quote), en cualquiera de sus ' +
      'respuestas de error (422 validation_error, 403 forbidden, 409 conflict). No sustituye a `code`. Un cliente que ' +
      'no la conoce la ignora',
  ).optional(),
  blockingShortId: z
    .string()
    .describe(
      'Solo con `reason: payment_blocked` (409 de POST /customer/orders): el `short_id` del pedido cancelado por el ' +
        '2.º rechazo del comprobante cuyo caso hay que resolver antes de pedir otro. Un cliente que no lo conoce lo ignora',
    )
    .optional(),
  blockingOrderId: z
    .string()
    .uuid()
    .describe(
      'Solo con `reason: payment_blocked`: el UUID del pedido de `blockingShortId`, para abrirlo con ' +
        'GET /customer/orders/{id}. Solo va si ese pedido es de la cuenta de la sesión; puede faltar',
    )
    .optional(),
  previousShortId: z
    .string()
    .describe(
      'Solo en el 409 `conflict` de POST /business/orders que avisa de un posible repetido: el `short_id` del pedido ' +
        'manual reciente del mismo negocio que más se parece a este envío; `detail` nombra hasta cinco. No se creó nada. Para crear de todas formas, ' +
        'el envío siguiente lleva los mismos datos, otra `Idempotency-Key` y `previousNotice: { key, shortId }`, con la ' +
        'clave que recibió este aviso y este código. Sin este campo, el 409 es de una clave que ya se usó',
    )
    .optional(),
})

function successContent(res: SuccessResponse): JsonSchema | undefined {
  if (res.envelope === 'none') return undefined
  if (!res.schema) {
    return { 'application/json': { schema: { description: res.description } } }
  }
  const body = res.envelope === 'data' ? z.object({ data: res.schema }) : res.schema
  return { 'application/json': { schema: toSchema(body, 'output') } }
}

/** Rutas que el proxy nunca rechaza por versión: una app obsoleta tiene que poder leerlas. */
const ALWAYS_OPEN_PATHS = new Set(['/config', '/health'])

function errorResponses(op: OperationSpec): Record<string, JsonSchema> {
  const codes: ApiErrorCode[] = [...(op.errors ?? []), 'internal_error']
  // El proxy evalúa la versión de la app en TODA ruta salvo /config y /health.
  if (!ALWAYS_OPEN_PATHS.has(op.path)) codes.push('client_upgrade_required')
  const byStatus = new Map<number, ApiErrorCode[]>()
  for (const code of codes) {
    const status = ERROR_CODE_STATUS[code]
    byStatus.set(status, [...(byStatus.get(status) ?? []), code])
  }
  const out: Record<string, JsonSchema> = {}
  for (const [status, list] of [...byStatus].sort(([a], [b]) => a - b)) {
    out[String(status)] = {
      description: `Problem Details (RFC 9457). \`code\`: ${list.join(', ')}`,
      content: {
        'application/problem+json': { schema: { $ref: '#/components/schemas/ProblemDetails' } },
      },
    }
  }
  return out
}

/**
 * Cabeceras que mandan las apps nativas. Opcionales: las PWAs no las mandan y
 * nunca se bloquean. Con versión por debajo del mínimo de su app y plataforma,
 * la respuesta es 426 `client_upgrade_required`.
 */
const CLIENT_HEADER_PARAMS: [string, string, JsonSchema][] = [
  [
    'X-Tindivo-Platform',
    'Plataforma de la app',
    { type: 'string', enum: ['ios', 'android', 'web'] },
  ],
  [
    'X-Tindivo-App',
    'App que llama',
    { type: 'string', enum: ['customer', 'negocios', 'motorizados'] },
  ],
  [
    'X-Tindivo-App-Version',
    'Versión de la app (x.y.z). Si está por debajo del mínimo de /config para su app y plataforma, 426',
    { type: 'string', example: '1.2.0' },
  ],
  ['X-Tindivo-Build', 'Número de build de la app', { type: 'string', example: '57' }],
]

function parameters(op: OperationSpec): JsonSchema[] {
  const params: JsonSchema[] = []
  for (const [name, schema] of Object.entries(op.pathParams ?? {})) {
    params.push({ name, in: 'path', required: true, schema: toSchema(schema, 'input') })
  }
  if (op.query) {
    const shape = op.query.shape as Record<string, z.ZodType>
    for (const [name, schema] of Object.entries(shape)) {
      params.push({
        name,
        in: 'query',
        required: !schema.safeParse(undefined).success,
        schema: toSchema(schema, 'input'),
      })
    }
  }
  if (!ALWAYS_OPEN_PATHS.has(op.path)) {
    for (const [name, description, schema] of CLIENT_HEADER_PARAMS) {
      params.push({ name, in: 'header', required: false, description, schema })
    }
  }
  if (op.idempotent) {
    params.push({
      name: 'Idempotency-Key',
      in: 'header',
      // Obligatoria: sin ella la ruta responde 422 antes de mirar nada más.
      required: true,
      description:
        'UUID nuevo por intento de compra. Repetir la misma clave devuelve el resultado ya creado, ' +
        'sin duplicarlo. Tiene que ser un UUID: otra cosa se rechaza con 422',
      schema: { type: 'string', format: 'uuid' },
    })
  }
  return params
}

function operation(op: OperationSpec): JsonSchema {
  const responses: Record<string, JsonSchema> = {}
  for (const [status, res] of Object.entries(op.success)) {
    const content = successContent(res)
    responses[status] = content
      ? { description: res.description, content }
      : { description: res.description }
  }
  Object.assign(responses, errorResponses(op))

  const out: JsonSchema = {
    operationId: op.operationId,
    summary: op.summary,
    tags: op.tags,
    responses,
  }
  if (op.description) out.description = op.description
  const params = parameters(op)
  if (params.length) out.parameters = params
  if (op.body) {
    out.requestBody = {
      required: !op.bodyOptional,
      content: { 'application/json': { schema: toSchema(op.body, 'input') } },
    }
  }
  out.security = op.auth === 'none' ? [] : [{ bearerAuth: [] }]
  if (op.auth === 'customer') out['x-tindivo-role'] = 'customer'
  if (!op.documented) out['x-tindivo-pending'] = true
  return out
}

export function buildOpenApiDocument(operations: OperationSpec[] = OPERATIONS): JsonSchema {
  const paths: Record<string, Record<string, JsonSchema>> = {}
  for (const op of operations) {
    let byMethod = paths[op.path]
    if (!byMethod) {
      byMethod = {}
      paths[op.path] = byMethod
    }
    byMethod[op.method] = operation(op)
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'Tindivo API',
      version: 'v1',
      description:
        'Contrato REST de las apps del cliente. Las rutas heredadas se documentan como son hoy (algunas sin la ' +
        'envoltura `{ data }`). Las operaciones con `x-tindivo-pending` aún no tienen la respuesta descrita: no ' +
        'generes código contra ellas. Los campos con `x-known-values` son enums abiertos: un valor nuevo no debe ' +
        'romper el cliente.',
    },
    servers: [{ url: 'https://apiv2.tindivo.com/api/v1', description: 'Producción' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token de Supabase Auth',
        },
      },
      schemas: { ProblemDetails: toSchema(ProblemForClientsSchema, 'output') },
    },
    paths,
  }
}
