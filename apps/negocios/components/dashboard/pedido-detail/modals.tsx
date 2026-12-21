'use client'

import { Button, cn, Icon } from '@tindivo/ui'
import { useState } from 'react'
import { cobroSuspendido, type OrderVM } from '@/lib/orders/view-model'
import { soles } from '../primitives'
import { printComanda } from './comanda-ticket'
import { PREP_PRESETS } from './constants'
import type { DetailItem, RejectReason } from './types'

export function ReasonModal({
  title,
  subtitle,
  reasons,
  confirmLabel,
  cancelLabel,
  warning,
  order,
  onClose,
  onConfirm,
}: {
  title: string
  subtitle: string
  reasons: RejectReason[]
  confirmLabel: string
  cancelLabel: string
  warning?: string | null
  order: OrderVM
  onClose: () => void
  onConfirm: (code: string, text: string) => void
}) {
  const [sel, setSel] = useState(0)
  return (
    <div className="absolute inset-0 z-[300] flex items-end justify-center bg-black/50">
      <div className="w-full max-w-[440px] rounded-t-[20px] bg-white p-5 pb-7 shadow-elev-3">
        <div className="mb-4 flex items-center gap-2.5">
          <div className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-danger-soft text-danger">
            <Icon weight={500} name="cancel" size={20} filled />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold">{title}</div>
            <div className="mt-px text-xs text-ink-muted">
              #{order.id} · {order.customer ?? 'Cliente'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-lg border-none bg-ink/[0.06]"
          >
            <Icon weight={500} name="close" size={16} />
          </button>
        </div>

        {warning && (
          <div className="mb-3 rounded-xl border border-amber-300 bg-amber-100 px-3 py-2.5 text-[13px] font-semibold text-amber-900">
            {warning}
          </div>
        )}
        <div className="mb-2.5 text-xs font-bold uppercase tracking-[0.06em] text-ink-muted">
          {subtitle}
        </div>
        <div className="mb-4 flex flex-col gap-1.5">
          {reasons.map((r, i) => (
            <button
              type="button"
              key={r.code + i}
              onClick={() => setSel(i)}
              className={cn(
                'flex cursor-pointer items-center gap-2.5 rounded-xl border-transparent px-3 py-2.5 text-left text-[13px]',
                i === sel ? 'bg-ink text-white' : 'bg-surface text-ink',
              )}
            >
              <div
                className={cn(
                  'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2',
                  i === sel ? 'border-white bg-white' : 'border-border bg-transparent',
                )}
              >
                {i === sel && <div className="h-[7px] w-[7px] rounded-full bg-ink" />}
              </div>
              {r.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-ink/[0.06] px-5 py-3 text-[15px] font-semibold text-ink transition-transform active:scale-[0.98] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => {
              const r = reasons[sel]
              if (r) onConfirm(r.code, r.label)
            }}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-danger px-5 py-3 text-[15px] font-semibold text-white transition-transform active:scale-[0.98] disabled:opacity-50"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * ACEPTAR UN PEDIDO. Y, EN UN RECOJO «AHORA», COBRARLO. (0224)
 *
 * En un recojo de mostrador el cliente está de pie delante de la caja, y ese es
 * el único instante en que se le puede cobrar: después de aquí hay una cocción
 * entera, y quien se va en ese rato deja un plato hecho y sin pagar. Por eso
 * `advance_order` EXIGE `paymentReal` para aceptar uno de estos, y por eso la
 * pregunta vive en este modal y no en el pie de entrega.
 *
 * EL COBRO VA ARRIBA DEL TIEMPO, y no es orden alfabético: es el orden en que
 * ella hace las cosas. Primero recibe el dinero, después estima la cocina.
 *
 * NINGUNA DE LAS DOS RESPUESTAS VIENE MARCADA, por lo mismo que la pregunta del
 * recojo en el checkout: es la declaración de un hecho que solo ella puede
 * comprobar. Un `paid_cash` por defecto convertiría en efectivo cada Yape que
 * pasara por la caja sin que nadie lo mirara, y el corte de la noche cuadraría
 * contra un número inventado.
 */
export function PrepTimeModal({
  order,
  onClose,
  onConfirm,
}: {
  order: OrderVM
  onClose: () => void
  onConfirm: (prep: number, paymentReal?: 'paid_cash' | 'paid_yape') => void
}) {
  const [sel, setSel] = useState(20)
  const [cobro, setCobro] = useState<'paid_cash' | 'paid_yape' | null>(null)
  // El prepago no entra: su dinero ya está dentro y lo selló `validate_order`.
  const cobraEnMostrador =
    order.method === 'pickup' && order.pickupTiming === 'now' && order.payment !== 'prepaid'
  const falta = cobraEnMostrador && cobro === null
  return (
    <div className="absolute inset-0 z-[300] flex items-end justify-center bg-black/50">
      <div className="w-full max-w-[440px] rounded-t-[20px] bg-white p-5 pb-7 shadow-elev-3">
        <div className="mb-4 flex items-center gap-2.5">
          <div className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-brand-soft text-brand">
            <Icon weight={500} name="schedule" size={20} filled />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold">
              {cobraEnMostrador ? 'Cobra y manda a cocina' : 'Tiempo de preparación'}
            </div>
            <div className="mt-px text-xs text-ink-muted">
              #{order.id} · {order.customer ?? 'Cliente'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-lg border-none bg-ink/[0.06]"
          >
            <Icon weight={500} name="close" size={16} />
          </button>
        </div>

        {cobraEnMostrador && (
          <div className="mb-5">
            {/* CUÁNTO. La hoja se llama «Cobra y manda a cocina» y era la única
                pantalla de cobro del panel que no decía el importe: el total
                quedaba detrás de la hoja, tapado por ella, justo mientras el
                cliente espera con la plata en la mano. Va antes que la
                pregunta porque es antes en el tiempo — primero cobra el monto,
                después declara con qué se lo pagaron. */}
            <div className="mb-3.5 flex items-baseline justify-between gap-2 rounded-xl bg-ink/[0.04] px-3.5 py-2.5">
              <span className="text-xs font-bold uppercase tracking-[0.06em] text-ink-muted">
                Cóbrale
              </span>
              <span className="font-mono text-[22px] font-bold tabular-nums text-ink tracking-tight">
                {soles(order.total)}
              </span>
            </div>
            <div className="mb-2.5 text-xs font-bold uppercase tracking-[0.06em] text-ink-muted">
              ¿Con qué te pagó?
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { v: 'paid_cash', label: 'Efectivo', icon: 'payments' },
                  { v: 'paid_yape', label: 'Yape/Plin', icon: 'qr_code_2' },
                ] as const
              ).map((o) => (
                <Button
                  type="button"
                  key={o.v}
                  variant={o.v === cobro ? 'success' : 'outline'}
                  aria-pressed={o.v === cobro}
                  onClick={() => setCobro(o.v)}
                  className="w-full"
                >
                  <Icon weight={500} name={o.icon} size={18} filled /> {o.label}
                </Button>
              ))}
            </div>
            <div className="mt-2 text-[11px] text-ink-muted">
              Cóbrale antes de mandarlo a cocina. Si no está o no paga, rechaza el pedido: no se
              cocina nada.
            </div>
          </div>
        )}

        <div className="mb-2.5 text-xs font-bold uppercase tracking-[0.06em] text-ink-muted">
          Selecciona el tiempo estimado para cocinar
        </div>

        <div className="mb-5 grid grid-cols-3 gap-2">
          {PREP_PRESETS.map((m) => (
            <button
              type="button"
              key={m}
              onClick={() => setSel(m)}
              className={cn(
                'cursor-pointer rounded-xl py-3 text-sm font-bold transition-all',
                m === sel
                  ? 'border-transparent bg-ink text-white'
                  : 'border border-border bg-white text-ink',
              )}
            >
              {m} min
            </button>
          ))}
        </div>

        <div className="grid grid-cols-[1fr_2fr] gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-ink/[0.06] px-5 py-3 text-[15px] font-semibold text-ink transition-transform active:scale-[0.98] disabled:opacity-50"
          >
            Cancelar
          </button>
          <Button
            type="button"
            variant="success"
            className="w-full"
            onClick={() => onConfirm(sel, cobro ?? undefined)}
            disabled={falta}
          >
            {/* El botón PIDE lo que falta en vez de quedarse gris y mudo: es el
                mismo patrón del CTA del checkout, que dice «Responde si vas
                ahora» en lugar de deshabilitarse sin explicar. */}
            {falta
              ? 'Dinos con qué pagó'
              : cobraEnMostrador
                ? 'Cobré · a cocina'
                : 'Confirmar y empezar'}
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Confirmación directa del prepago: la cajera ya vio la plata en su cuenta de
 * Yape/Plin y no espera la captura del cliente.
 *
 * Es el ÚNICO botón del panel que mueve dinero por la palabra de quien lo
 * pulsa: no hay comprobante que mirar después, y `preparing` ya no se deshace
 * solo. De ahí que el aviso vaya en rojo y no como nota al pie, y que el botón
 * diga qué se está afirmando ("pago recibido") en vez de un "confirmar" que no
 * compromete a nada.
 */
export function ConfirmDirectPaymentModal({
  order,
  onClose,
  onConfirm,
}: {
  order: OrderVM
  onClose: () => void
  onConfirm: (prep: number) => void
}) {
  const [sel, setSel] = useState(20)
  return (
    <div className="absolute inset-0 z-[300] flex items-end justify-center bg-black/50">
      <div className="max-h-full w-full max-w-[440px] overflow-y-auto rounded-t-[20px] bg-white p-5 pb-7 shadow-elev-3">
        <div className="mb-4 flex items-center gap-2.5">
          <div className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-success-soft text-success">
            <Icon weight={500} name="account_balance_wallet" size={20} filled />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold">¿Confirmar pago recibido?</div>
            <div className="mt-px text-xs text-ink-muted">
              #{order.id} · {order.customer ?? 'Cliente'}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-lg border-none bg-ink/[0.06]"
          >
            <Icon weight={500} name="close" size={16} />
          </button>
        </div>

        <div className="mb-3 flex items-center justify-between rounded-xl border border-success/40 bg-success/10 px-3.5 py-3">
          <span className="text-[13px] font-semibold text-success">Monto por Yape / Plin</span>
          <span className="font-mono text-[20px] font-extrabold text-success">
            {soles(order.total)}
          </span>
        </div>

        <div className="mb-4 flex gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-3">
          <Icon
            weight={500}
            name="warning"
            size={18}
            filled
            className="mt-px shrink-0 text-danger"
          />
          <div className="text-[12px] leading-[1.45] text-danger">
            Revisa tu cuenta y asegúrate de que el dinero <strong>ya entró</strong> antes de
            continuar. El pedido pasa directo a cocina y no habrá comprobante que revisar después.
          </div>
        </div>

        <div className="mb-2.5 text-xs font-bold uppercase tracking-[0.06em] text-ink-muted">
          Tiempo estimado de preparación
        </div>
        <div className="mb-5 grid grid-cols-3 gap-2">
          {PREP_PRESETS.map((m) => (
            <button
              type="button"
              key={m}
              onClick={() => setSel(m)}
              className={cn(
                'cursor-pointer rounded-xl py-3 text-sm font-bold transition-all',
                m === sel
                  ? 'border-transparent bg-ink text-white'
                  : 'border border-border bg-white text-ink',
              )}
            >
              {m} min
            </button>
          ))}
        </div>

        <div className="grid grid-cols-[1fr_2fr] gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-ink/[0.06] px-5 py-3 text-[15px] font-semibold text-ink transition-transform active:scale-[0.98] disabled:opacity-50"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => onConfirm(sel)}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-success px-5 py-3 text-[15px] font-semibold text-white transition-transform active:scale-[0.98] disabled:opacity-50"
          >
            <Icon weight={500} name="check_circle" size={18} filled /> Sí, pago recibido
          </button>
        </div>
      </div>
    </div>
  )
}

const PAUSE_OPTS: { label: string; sub: string; min: number | null; default?: boolean }[] = [
  { label: '15 minutos', sub: 'Para un pico rápido', min: 15 },
  { label: '30 minutos', sub: 'La opción más común', min: 30, default: true },
  { label: '1 hora', sub: 'Para horas de alta demanda', min: 60 },
  { label: '2 horas', sub: 'Para el resto del turno', min: 120 },
  { label: 'Hasta que reactive', sub: 'Sin tiempo fijo', min: null },
]

export function PausarModal({
  busy,
  onClose,
  onConfirm,
}: {
  busy: boolean
  onClose: () => void
  onConfirm: (minutes: number | null) => void
}) {
  const [sel, setSel] = useState(1)
  return (
    <div className="absolute inset-0 z-[200] flex items-center justify-center bg-black/45 p-5">
      <div className="w-full max-w-[340px] rounded-[20px] bg-white p-5 shadow-elev-4">
        <div className="mb-3.5 flex items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px] bg-warning-soft text-warning">
            <Icon weight={500} name="pause_circle" size={22} filled />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-base font-bold">Pausar pedidos</div>
            <div className="mt-px text-xs text-ink-muted">¿Por cuánto tiempo?</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-[30px] w-[30px] cursor-pointer items-center justify-center rounded-lg border-none bg-ink/[0.06]"
          >
            <Icon weight={500} name="close" size={16} />
          </button>
        </div>

        <div className="mb-3.5 flex flex-col gap-1">
          {PAUSE_OPTS.map((o, i) => (
            <button
              type="button"
              key={o.label}
              onClick={() => setSel(i)}
              className={cn(
                'flex cursor-pointer items-center gap-2.5 rounded-lg border-transparent px-3 py-2 text-left',
                i === sel ? 'bg-ink text-white' : 'bg-surface text-ink',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold">{o.label}</div>
                <div className="text-[11px] text-ink-muted opacity-65">{o.sub}</div>
              </div>
              {i === sel && <Icon weight={500} name="check" size={16} />}
            </button>
          ))}
        </div>

        <div className="mb-3 rounded-lg bg-warning-soft p-2.5 text-xs text-warning">
          <strong>Los pedidos activos continúan</strong> su flujo. Solo se bloquean los nuevos desde
          la web.
        </div>
        <button
          type="button"
          onClick={() => onConfirm(PAUSE_OPTS[sel]?.min ?? null)}
          disabled={busy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand px-6 py-4 text-base font-semibold text-white transition-transform active:scale-[0.98] disabled:opacity-50"
        >
          {PAUSE_OPTS[sel]?.min
            ? `Confirmar pausa de ${PAUSE_OPTS[sel]?.label.toLowerCase()}`
            : 'Confirmar pausa'}
        </button>
      </div>
    </div>
  )
}

export function ComandaModal({
  order,
  items,
  bizName,
  onClose,
}: {
  order: OrderVM
  items: DetailItem[]
  bizName?: string
  onClose: () => void
}) {
  const [activeTab, setActiveTab] = useState<'cocina' | 'motorizado'>('cocina')

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Comanda de pedido"
      className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-white shadow-elev-4">
        {/* Header con Pestañas Cocina / Motorizado */}
        <div className="flex flex-col border-b border-border bg-surface px-5 pt-4 pb-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand/10 text-brand">
                <Icon
                  weight={500}
                  name={activeTab === 'cocina' ? 'restaurant' : 'two_wheeler'}
                  size={20}
                />
              </div>
              <div>
                <div className="text-[16px] font-bold text-ink">
                  {activeTab === 'cocina' ? 'Comanda de Cocina' : 'Comanda de Motorizado'}
                </div>
                <div className="text-[12px] font-medium text-ink-muted">
                  #{order.id} · {order.customer ?? 'Cliente'} ({items.length}{' '}
                  {items.length === 1 ? 'ítem' : 'ítems'})
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border-none bg-ink/[0.06] text-ink hover:bg-ink/[0.12]"
            >
              <Icon weight={500} name="close" size={18} />
            </button>
          </div>

          {/* Selector de modo */}
          <div className="mt-3 flex rounded-xl border border-border/80 bg-white p-1 shadow-xs">
            <button
              type="button"
              onClick={() => setActiveTab('cocina')}
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-bold transition-colors',
                activeTab === 'cocina'
                  ? 'bg-ink text-white shadow-xs'
                  : 'text-ink-muted hover:text-ink',
              )}
            >
              <Icon weight={500} name="restaurant" size={15} />
              <span>Vista Cocina</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('motorizado')}
              className={cn(
                'flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-bold transition-colors',
                activeTab === 'motorizado'
                  ? 'bg-ink text-white shadow-xs'
                  : 'text-ink-muted hover:text-ink',
              )}
            >
              <Icon weight={500} name="two_wheeler" size={15} />
              <span>Vista Motorizado</span>
            </button>
          </div>
        </div>

        {/* Contenido según pestaña */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-5">
          {activeTab === 'cocina' ? (
            <>
              {/* Banner de Cocina: Cliente destacado */}
              <div className="rounded-xl border-2 border-dashed border-ink/40 bg-surface/80 p-3.5 text-center">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-ink-muted">
                  CLIENTE
                </div>
                <div className="text-[20px] font-black uppercase text-ink">
                  {order.customer ?? 'Cliente'}
                </div>
                <div className="mt-1 inline-block rounded-full bg-ink px-2.5 py-0.5 text-[11px] font-bold text-white">
                  {order.method === 'delivery' ? 'DELIVERY' : 'RECOJO EN LOCAL'}
                </div>
              </div>

              {/* Items para Cocina (sin precios, notas destacadas) */}
              <div className="flex flex-col gap-2.5">
                {items.map((it, idx) => (
                  <div
                    key={idx}
                    className="flex flex-col gap-1.5 rounded-xl border border-border/80 bg-surface/40 p-3.5"
                  >
                    <div className="flex items-start gap-2.5">
                      <span className="flex h-7 min-w-[32px] items-center justify-center rounded-lg bg-ink px-2 text-[15px] font-black text-white">
                        {it.qty}×
                      </span>
                      <span className="text-[16px] font-extrabold uppercase text-ink">
                        {it.name}
                      </span>
                    </div>
                    {it.mods && (
                      <div className="pl-10 text-[13px] font-semibold text-ink-muted">
                        • {it.mods}
                      </div>
                    )}
                    {it.note && (
                      <div className="mt-1 flex items-start gap-2 rounded-lg border-2 border-ink bg-amber-50 px-3 py-2 text-[13px] font-black text-ink">
                        <Icon
                          weight={500}
                          name="priority_high"
                          size={16}
                          className="mt-0.5 shrink-0 text-ink"
                        />
                        <span>NOTA: {it.note.toUpperCase()}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              {/* Datos de Entrega para Motorizado */}
              <div className="flex flex-col gap-1.5 rounded-xl border border-border/80 bg-surface/60 p-3.5 text-[13px]">
                <div className="flex justify-between">
                  <span className="font-bold text-ink-muted">Cliente:</span>
                  <span className="font-extrabold text-ink">{order.customer ?? 'Cliente'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-bold text-ink-muted">Teléfono:</span>
                  <span className="font-semibold text-ink">{order.phone ?? 'No registrado'}</span>
                </div>
                {order.method === 'delivery' && (
                  <>
                    <div className="flex justify-between">
                      <span className="font-bold text-ink-muted">Dirección:</span>
                      <span className="max-w-[70%] text-right font-extrabold text-ink">
                        {order.address ?? order.addressRef ?? 'Sin dirección'}
                      </span>
                    </div>
                    {order.addressRef && order.address !== order.addressRef && (
                      <div className="flex justify-between">
                        <span className="font-bold text-ink-muted">Referencia:</span>
                        <span className="max-w-[70%] text-right font-semibold text-ink">
                          {order.addressRef}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span className="font-bold text-ink-muted">Motorizado:</span>
                      <span className="font-bold text-brand">
                        {order.driver?.name ?? 'Por asignar'}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* Items con precios */}
              <div className="flex flex-col gap-2">
                {items.map((it, idx) => (
                  <div
                    key={idx}
                    className="flex flex-col gap-1 rounded-xl border border-border/70 bg-surface/30 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 min-w-[26px] items-center justify-center rounded-md bg-ink px-1.5 text-[12px] font-bold text-white">
                          {it.qty}×
                        </span>
                        <span className="text-[14px] font-bold text-ink">{it.name}</span>
                      </div>
                      <span className="font-mono text-[14px] font-bold text-ink">
                        {soles(it.price * it.qty)}
                      </span>
                    </div>
                    {it.mods && <div className="pl-8 text-[12px] text-ink-muted">• {it.mods}</div>}
                    {it.note && (
                      <div className="mt-1 pl-8 text-[12px] font-bold text-amber-900">
                        Nota: {it.note}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Desglose de totales */}
              <div className="flex flex-col gap-1 rounded-xl border border-border/80 bg-surface p-3 text-[13px]">
                <div className="flex justify-between text-ink-muted">
                  <span>Subtotal productos:</span>
                  <span className="font-mono font-semibold">
                    {soles(order.subtotal ?? order.total - (order.deliveryFee ?? 0))}
                  </span>
                </div>
                {order.method === 'delivery' && (
                  <div className="flex justify-between text-ink-muted">
                    <span>Costo de envío:</span>
                    <span className="font-mono font-semibold">{soles(order.deliveryFee ?? 0)}</span>
                  </div>
                )}
                <div className="mt-1.5 flex justify-between border-t border-border pt-1.5 text-[15px] font-black text-ink">
                  <span>{cobroSuspendido(order) ? 'TOTAL:' : 'TOTAL A COBRAR:'}</span>
                  <span className="font-mono">{soles(order.total)}</span>
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer con botones directos */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-border/80 bg-white px-3.5 py-2 text-[12px] font-bold text-ink hover:bg-surface active:scale-[0.98]"
          >
            Cerrar
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => printComanda({ order, items, bizName, mode: 'cocina' })}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-white px-3.5 py-2 text-[12px] font-bold text-ink shadow-xs transition-transform hover:bg-surface active:scale-[0.98]"
            >
              <Icon weight={500} name="restaurant" size={15} className="text-brand" />
              <span>Imprimir Cocina</span>
            </button>
            {order.method !== 'pickup' && (
              <button
                type="button"
                onClick={() => printComanda({ order, items, bizName, mode: 'motorizado' })}
                className="inline-flex items-center gap-1.5 rounded-xl bg-ink px-4 py-2 text-[12px] font-bold text-white shadow-xs transition-transform hover:bg-ink/90 active:scale-[0.98]"
              >
                <Icon weight={500} name="two_wheeler" size={15} className="text-white" />
                <span>Imprimir Motorizado</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
