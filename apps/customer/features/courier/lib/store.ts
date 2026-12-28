'use client'

import { create } from 'zustand'
import {
  type CourierDraft,
  type CourierEditingPoint,
  type CourierFlowStep,
  type CourierOrderResult,
  type CourierPoint,
  emptyCourierDraft,
} from '../types'
import { placeReference } from './places'
import type { CourierRoute } from './routes'

/** Lo que se está escribiendo en el mapa y aún no está en el borrador. Lo pone la pantalla que lo tiene. */
export const typing: { current: (() => Partial<CourierPoint>) | null } = { current: null }

/** Todo lo que hace falta para seguir donde se estaba. */
export type CourierSnapshot = Pick<
  CourierState,
  'step' | 'draft' | 'fromBusiness' | 'editingPoint' | 'returnStep'
>

interface CourierState {
  open: boolean
  step: CourierFlowStep
  draft: CourierDraft
  /** true si el flujo entró "desde un negocio" (Main.dc.html) — bloquea `route`. */
  fromBusiness: boolean
  /** La entrega recién creada o la que se está siguiendo. */
  tracking: CourierOrderResult | null
  trackingShortId: string | null
  /** Qué punto se está fijando en `pin-drop`/`pin-note`. `null` fuera de ese subflujo. */
  editingPoint: CourierEditingPoint | null
  /**
   * A qué paso volver al terminar (o cancelar) el pin-drop. `'trip-details'`
   * marca el camino por defecto: A → B → `trip-details`, y también la
   * corrección de un punto desde `trip-details`.
   */
  returnStep: CourierFlowStep | null
  /** La solicitud ya salió y falta la respuesta. */
  sending: boolean
  /** Entró otra cuenta mientras se pedía: en qué quedó, para `owner`. */
  notice: { message: string; owner: string } | null

  openSheet: (opts?: { step?: CourierFlowStep }) => void
  openForBusiness: (business: {
    id: string
    /**
     * Fila de `directory_businesses`, o null si el punto es una referencia del
     * pueblo (`map_landmarks`): la columna del pedido tiene FK al directorio.
     */
    directoryBusinessId: string | null
    name: string
    lat: number
    lng: number
    referenceText: string
    phone: string | null
  }) => void
  /**
   * El enlace de una tienda (`tindivo.com/entregas?lugar=…`): abre el flujo de
   * cero con A ya puesto en ese lugar (sus coordenadas las cargó Jesús a mano)
   * y pasa directo al pin de B.
   */
  openAtPlace: (place: { name: string; lat: number; lng: number }) => void
  /**
   * «Repetir una entrega» (en el pin de A): la ruta entera puesta y directo a
   * `trip-details`. «Listo y pagado» y el peso NO se copian: se confirman para
   * cada envío.
   */
  repeatRoute: (route: CourierRoute) => void
  closeSheet: () => void
  /** Se fue la cuenta que lo escribió: sus contactos y sus puntos no quedan. El seguimiento es público y sigue abierto. */
  forget: () => void
  /** Lo escrito hasta ahora, con lo que aún está solo en el mapa. `null`: no hay nada a medias. */
  snapshot: () => CourierSnapshot | null
  restore: (snapshot: CourierSnapshot) => void
  goTo: (step: CourierFlowStep) => void
  updateDraft: (patch: Partial<CourierDraft>) => void
  updatePoint: (which: CourierEditingPoint, patch: Partial<CourierDraft['origin']>) => void
  openTracking: (shortId: string, result?: CourierOrderResult | null) => void
  submitted: (result: CourierOrderResult) => void
  /** Pedir-1/3b/4a → Pedir-2: abre el mapa a pantalla completa para `which`. */
  beginEditPoint: (which: CourierEditingPoint) => void
  /** Vuelve al paso anterior sin guardar nada del punto que se estaba fijando. */
  cancelEditPoint: () => void
  /**
   * Confirma el pin. Con `referenceText` (camino por defecto, la referencia se
   * escribe en la misma pantalla del mapa) guarda coordenada y texto juntos y
   * avanza: A → B → `trip-details`, o de vuelta a `trip-details` si se estaba
   * corrigiendo un punto. Sin él (camino de negocio) pasa a `pin-note`.
   */
  confirmPinDrop: (
    coordinates: { lat: number; lng: number },
    accuracyM: number | null,
    referenceText?: string,
  ) => void
  /** Pedir-2b → paso de origen: guarda el texto y vuelve. */
  confirmPinNote: (referenceText: string) => void
  /**
   * Pasa de fijar un punto a fijar el otro SIN salir del mapa (p. ej. de B
   * volver a A). Lo que ya había avanzado en el punto que se deja (`patch`:
   * referencia escrita, y coordenada si el pin ya estaba asentado) se guarda en
   * el borrador, para que al volver a él no haya que empezar de cero.
   */
  switchEditingPoint: (which: CourierEditingPoint, patch: Partial<CourierDraft['origin']>) => void
}

function isPointComplete(point: CourierDraft['origin']): boolean {
  return point.coordinates != null && point.referenceText.trim().length > 0
}

export const useCourierStore = create<CourierState>((set, get) => ({
  open: false,
  step: 'pin-drop',
  draft: emptyCourierDraft(),
  fromBusiness: false,
  tracking: null,
  trackingShortId: null,
  editingPoint: null,
  returnStep: null,
  sending: false,
  notice: null,

  // Sin `step` es el camino por defecto, mapa primero: se abre directo el
  // pin del punto A y, al confirmarlo, el del B (ver `confirmPinDrop`).
  openSheet: (opts) =>
    set({
      open: true,
      draft: emptyCourierDraft(),
      fromBusiness: false,
      ...(opts?.step
        ? { step: opts.step, editingPoint: null, returnStep: null }
        : { step: 'pin-drop', editingPoint: 'origin', returnStep: 'trip-details' }),
    }),

  openAtPlace: (place) => {
    const name = place.name.trim()
    const draft = emptyCourierDraft()
    set({
      open: true,
      fromBusiness: false,
      draft: {
        ...draft,
        origin: {
          ...draft.origin,
          coordinates: { lat: place.lat, lng: place.lng },
          referenceText: placeReference(name),
          label: name,
          contactName: name,
        },
      },
      step: 'pin-drop',
      editingPoint: 'destination',
      returnStep: 'trip-details',
    })
  },

  repeatRoute: (route) =>
    set({
      draft: {
        ...emptyCourierDraft(),
        origin: route.origin,
        destination: route.destination,
        itemDescription: route.itemDescription,
        payer: route.payer,
      },
      step: 'trip-details',
      editingPoint: null,
      returnStep: null,
    }),

  openForBusiness: (business) =>
    set({
      open: true,
      step: 'confirm',
      fromBusiness: true,
      draft: {
        ...emptyCourierDraft(),
        origin: {
          contactName: business.name,
          contactPhone: business.phone ?? '',
          coordinates: { lat: business.lat, lng: business.lng },
          accuracyM: null,
          referenceText: business.referenceText,
          directoryBusinessId: business.directoryBusinessId ?? undefined,
          label: business.name,
        },
        itemDescription: `Pedido de ${business.name}`,
      },
    }),

  closeSheet: () => set({ open: false }),

  forget: () =>
    set((s) => ({
      draft: emptyCourierDraft(),
      tracking: null,
      fromBusiness: false,
      ...(s.step === 'tracking' ? {} : { open: false, editingPoint: null, returnStep: null }),
    })),

  snapshot: () => {
    const { open, step, draft, fromBusiness, editingPoint, returnStep } = get()
    if (!open || step === 'tracking') return null
    const point = editingPoint && {
      [editingPoint]: { ...draft[editingPoint], ...typing.current?.() },
    }
    return { step, draft: { ...draft, ...point }, fromBusiness, editingPoint, returnStep }
  },

  restore: (snapshot) => set({ ...snapshot, open: true }),

  goTo: (step) => set({ step }),

  updateDraft: (patch) => set((s) => ({ draft: { ...s.draft, ...patch } })),

  updatePoint: (which, patch) =>
    set((s) => ({
      draft: { ...s.draft, [which]: { ...s.draft[which], ...patch } },
    })),

  openTracking: (shortId, result) =>
    set({
      open: true,
      step: 'tracking',
      trackingShortId: shortId,
      tracking: result ?? get().tracking,
    }),

  submitted: (result) =>
    set({ step: 'tracking', tracking: result, trackingShortId: result.shortId }),

  beginEditPoint: (which) =>
    set((s) => ({ editingPoint: which, returnStep: s.step, step: 'pin-drop' })),

  cancelEditPoint: () =>
    set((s) => {
      if (s.returnStep === 'trip-details') {
        // Corrigiendo un punto desde `trip-details`: se vuelve ahí sin tocar nada.
        if (isPointComplete(s.draft.origin) && isPointComplete(s.draft.destination)) {
          return { step: 'trip-details', editingPoint: null, returnStep: null }
        }
        // Armando la ruta por primera vez: atrás desde B es volver a A, y atrás
        // desde A es salir del flujo (todavía no hay nada que perder).
        if (s.editingPoint === 'destination') return { editingPoint: 'origin' }
        return { open: false, editingPoint: null, returnStep: null }
      }
      return { step: s.returnStep ?? 'route', editingPoint: null, returnStep: null }
    }),

  confirmPinDrop: (coordinates, accuracyM, referenceText) =>
    set((s) => {
      if (!s.editingPoint) return {}
      const draft = {
        ...s.draft,
        [s.editingPoint]: {
          ...s.draft[s.editingPoint],
          coordinates,
          accuracyM,
          ...(referenceText === undefined ? {} : { referenceText }),
        },
      }
      if (s.returnStep === 'trip-details' && referenceText !== undefined) {
        const other: CourierEditingPoint = s.editingPoint === 'origin' ? 'destination' : 'origin'
        if (isPointComplete(draft[other])) {
          return { draft, step: 'trip-details', editingPoint: null, returnStep: null }
        }
        return { draft, editingPoint: other }
      }
      // Camino de negocio (`confirm` vía `PointField`): la referencia se
      // escribe en un paso aparte.
      return { draft, step: 'pin-note' }
    }),

  confirmPinNote: (referenceText) =>
    set((s) => {
      if (!s.editingPoint) return {}
      return {
        draft: {
          ...s.draft,
          [s.editingPoint]: { ...s.draft[s.editingPoint], referenceText },
        },
        step: s.returnStep ?? 'route',
        editingPoint: null,
        returnStep: null,
      }
    }),

  switchEditingPoint: (which, patch) =>
    set((s) => {
      if (s.step !== 'pin-drop' || !s.editingPoint) return {}
      return {
        draft: { ...s.draft, [s.editingPoint]: { ...s.draft[s.editingPoint], ...patch } },
        editingPoint: which,
      }
    }),
}))
