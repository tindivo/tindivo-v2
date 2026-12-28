'use client'

import { AppealStatusSchema, RefundStatusSchema } from '@tindivo/contracts'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { deleteAccountHref } from '@/features/account/shown-account'
import type {
  Address,
  AppealSummary,
  OrderRow,
  Profile,
  ProfileStep,
} from '@/features/account/types'
import { useActiveOrders } from '@/lib/active-orders'
import { heirAfterRemoving, pickDefaultAddress, SAVED_ADDRESS_COLUMNS } from '@/lib/address-record'
import { removeAddress, type SaveAddressResult, setDefaultAddress } from '@/lib/address-save'
import { isOtherAccountIn, NOT_SENT } from '@/lib/api'
import { clearOnboardingResume } from '@/lib/onboarding-store'
import { saveOwnName } from '@/lib/own-name'
import { isStillIn } from '@/lib/session-account'
import {
  leavesNotice,
  type SIGN_OUT_MESSAGE,
  type SignOutResult,
  signOutDevice,
  signOutEverywhereDevice,
} from '@/lib/sign-out'
import { getSupabaseBrowser } from '@/lib/supabase/client'

export interface AccountStats {
  activeOrdersCount: number
  appealsCount: number
  pendingAppealsCount: number
  completedAppealsCount: number
}

export interface ProfileProgress {
  total: number
  completed: number
  missing: string[]
  steps: ProfileStep[]
}

/** Lo que hace falta de la sesión, leído una vez por carga de la página. */
interface SessionInfo {
  userId: string
  email: string
  metaName: string
}

/** Fila de `reports` tal como la devuelve el select del resumen de apelaciones. */
interface AppealRow {
  appeal_status: string | null
  refund_status: string | null
  orders: { short_id: string } | { short_id: string }[] | null
}

function toAppealSummaries(rows: AppealRow[]): AppealSummary[] {
  const summaries: AppealSummary[] = []
  for (const row of rows) {
    const appealStatus = AppealStatusSchema.safeParse(row.appeal_status)
    // Un report sin `appeal_status` todavía no es una apelación: no entra en los
    // contadores. Se descarta en silencio en vez de lanzar, que es lo que hace
    // la API. Allí el DTO es el producto y una fila incompleta es un bug que hay
    // que ver; aquí es un número en un badge, y reventar por él dejaría toda la
    // pantalla de cuenta en blanco.
    if (!appealStatus.success) continue
    const refundStatus = RefundStatusSchema.safeParse(row.refund_status)
    const order = Array.isArray(row.orders) ? row.orders[0] : row.orders
    summaries.push({
      appealStatus: appealStatus.data,
      refundStatus: refundStatus.success ? refundStatus.data : null,
      orderShortId: order?.short_id ?? null,
    })
  }
  return summaries
}

/** `account`: la cuenta que enseña esta pantalla; con otra se monta de nuevo. */
export function useAccountPage(account: string | null) {
  const router = useRouter()
  const [ready, setReady] = useState(false)
  const [profile, setProfile] = useState<Profile>({
    name: '',
    email: '',
    phone: '',
    phone_verified_at: null,
  })
  const [addresses, setAddresses] = useState<Address[]>([])
  const [orders, setOrders] = useState<OrderRow[]>([])
  const [appeals, setAppeals] = useState<AppealSummary[]>([])
  const [signingOut, setSigningOut] = useState(false)
  /** Ya salió y va camino al inicio. */
  const [left, setLeft] = useState(false)
  /** Lo que se está guardando: hasta saber si quedó, la pantalla no pasa a otra cuenta. */
  const [writing, setWriting] = useState(false)
  const [signOutError, setSignOutError] = useState<keyof typeof SIGN_OUT_MESSAGE | null>(null)

  /**
   * Los pedidos en curso salen del store compartido con la BottomNav, que ya
   * los pide para su badge. Antes esta pantalla lanzaba su PROPIA consulta a
   * `orders` con `{ count: 'exact', head: true }` y luego leía `data.length`
   * — que con `head: true` es siempre `null`, así que el contador marcaba 0
   * pasara lo que pasara, y la consulta se pagaba para nada.
   */
  const activeOrders = useActiveOrders()

  const sessionRef = useRef<SessionInfo | null>(null)
  const [otherAccountIn, setOtherAccountIn] = useState(false)

  /** La sesión, cacheada por carga: se pedía cuatro veces para leer lo mismo. */
  const readSession = useCallback(async (): Promise<SessionInfo | null> => {
    if (sessionRef.current) return sessionRef.current
    const { data } = await getSupabaseBrowser().auth.getSession()
    const session = data.session
    if (!session || session.user.id !== account) return null
    const meta = session.user.user_metadata as { full_name?: string } | undefined
    sessionRef.current = {
      userId: session.user.id,
      email: session.user.email ?? '',
      metaName: meta?.full_name ?? '',
    }
    return sessionRef.current
  }, [account])

  const reloadProfile = useCallback(async () => {
    const session = await readSession()
    if (!session) return
    const { data: prof } = await getSupabaseBrowser()
      .from('customer_profiles')
      .select('full_name,phone,phone_verified_at')
      .maybeSingle()
    // Contestó con la cuenta ya fuera: no es de quien enseña esta pantalla, o ya no se le enseña.
    if (!isStillIn(session.userId)) return

    setProfile({
      name: prof?.full_name ?? session.metaName,
      email: session.email,
      phone: prof?.phone ?? '',
      phone_verified_at: prof?.phone_verified_at ?? null,
    })
  }, [readSession])

  const loadData = useCallback(async () => {
    const session = await readSession()
    if (!session) return
    const supabase = getSupabaseBrowser()

    const [{ data: addrs }, { data: ords }, { data: reportRows }] = await Promise.all([
      supabase
        .from('customer_addresses')
        .select(SAVED_ADDRESS_COLUMNS)
        .order('is_default', { ascending: false }),
      supabase
        .from('orders')
        .select('id,short_id,status,order_amount,created_at')
        .eq('customer_user_id', session.userId)
        .order('created_at', { ascending: false })
        .limit(3),
      /**
       * El resumen de apelaciones, directo por PostgREST.
       *
       * Antes era `GET apiv2.tindivo.com/customer/appeals`: un salto
       * cross-origin (con su preflight) a una ruta que encadena `getUser` +
       * `user_roles` + `reports` + una URL firmada POR CADA apelación, todo en
       * serie y con `force-dynamic`. Medido contra producción: 470-750 ms solo
       * para la ruta 401, que ni toca la base; PostgREST responde en ~300 ms. Y
       * esa espera iba DENTRO del `Promise.all` que destapa la pantalla, así que
       * el esqueleto duraba lo que durase el enlace más lento — casi siempre
       * para acabar pintando «Sin reclamos».
       *
       * La policy `rep_participant_read` ya deja al cliente leer sus propios
       * reports, y aquí solo se necesitan los contadores y a qué pedido enlazar.
       * El comprobante de devolución (URL firmada, exige `service_role`) se ve
       * en el detalle del pedido y ese sigue pasando por la API.
       */
      supabase
        .from('reports')
        .select('appeal_status,refund_status,orders(short_id)')
        .eq('type', 'rejected_proof_disputed')
        .eq('customer_user_id', session.userId)
        .order('created_at', { ascending: false }),
    ])
    if (!isStillIn(session.userId)) return

    setAddresses((addrs ?? []) as Address[])
    setOrders((ords ?? []) as OrderRow[])
    setAppeals(toAppealSummaries((reportRows ?? []) as AppealRow[]))
  }, [readSession])

  useEffect(() => {
    let cancelled = false

    void (async () => {
      const session = await readSession()
      if (cancelled) return
      if (!session) {
        // Con otra ya dentro, la pantalla pasa sola a la suya.
        if (!isOtherAccountIn(account)) router.replace('/entrar?next=/cuenta')
        return
      }
      // Perfil y datos salen a la vez. Antes el perfil iba primero y `loadData`
      // no arrancaba hasta que volvía: un viaje de ida y vuelta entero de espera
      // antes de empezar siquiera a pedir lo demás.
      await Promise.all([reloadProfile(), loadData()])
      if (cancelled) return
      setReady(true)
    })()

    return () => {
      cancelled = true
    }
  }, [account, router, readSession, reloadProfile, loadData])

  const stats = useMemo<AccountStats>(() => {
    const pending = appeals.filter(
      (a) => a.appealStatus === 'pending' || a.appealStatus === 'in_review',
    ).length
    const completed = appeals.filter(
      (a) => a.appealStatus === 'approved' && a.refundStatus === 'completed',
    ).length
    return {
      activeOrdersCount: activeOrders.length,
      appealsCount: appeals.length,
      pendingAppealsCount: pending,
      completedAppealsCount: completed,
    }
  }, [activeOrders, appeals])

  const progress = useMemo<ProfileProgress>(() => {
    const hasName = Boolean(profile.name.trim())
    const isPhoneVerified = Boolean(profile.phone.trim() && profile.phone_verified_at)
    const defaultAddr = pickDefaultAddress(addresses)
    const hasAddress = defaultAddr != null

    const steps: ProfileStep[] = [
      {
        id: 'name',
        title: 'Nombre completo',
        description: hasName ? profile.name : 'Indícanos cómo llamarte',
        isCompleted: hasName,
        actionLabel: hasName ? 'Editar' : 'Completar',
      },
      {
        id: 'phone',
        title: 'Celular verificado',
        description: isPhoneVerified
          ? `+51 ${profile.phone}`
          : profile.phone.trim()
            ? `+51 ${profile.phone} (sin verificar)`
            : 'Para coordinar la entrega de tus pedidos',
        isCompleted: isPhoneVerified,
        actionLabel: isPhoneVerified ? 'Verificado' : 'Verificar',
      },
      {
        id: 'address',
        title: 'Dirección de entrega',
        description: hasAddress
          ? `${defaultAddr?.label ? `${defaultAddr.label} · ` : ''}${defaultAddr?.line || defaultAddr?.reference || 'Dirección guardada'}`
          : 'Guarda tu casa o trabajo para recibir pedidos',
        isCompleted: hasAddress,
        actionLabel: hasAddress ? 'Gestionar' : 'Agregar',
      },
    ]

    const missing: string[] = []
    if (!hasName) missing.push('Añade tu nombre')
    if (!isPhoneVerified) missing.push('Verifica tu celular')
    if (!hasAddress) missing.push('Añade una dirección de entrega')

    const total = steps.length
    const completed = steps.filter((s) => s.isCompleted).length

    return { total, completed, missing, steps }
  }, [profile, addresses])

  /** Lo que enseña esta pantalla es de una cuenta que ya no está dentro: no se vuelve a leer, que sería de la otra. */
  async function afterWriting(write: Promise<SaveAddressResult>): Promise<boolean> {
    setWriting(true)
    const result = await write
    setWriting(false)
    if (!result.ok && result.error === NOT_SENT) setOtherAccountIn(true)
    else await loadData()
    return result.ok
  }

  /** `true` si quedó. */
  async function setDefault(id: string): Promise<boolean> {
    const session = await readSession()
    if (!session) return false

    setAddresses((prev) =>
      prev.map((a) => ({
        ...a,
        is_default: a.id === id,
      })),
    )
    return afterWriting(setDefaultAddress(session.userId, id))
  }

  /**
   * Borrar tiene que dejar la libreta con una predeterminada.
   *
   * Era un `delete` a secas, y el botón de borrar vive dentro de la hoja de
   * edición de CUALQUIER dirección, la predeterminada incluida. Quien tuviera
   * dos y borrase esa quedaba con direcciones y ninguna marcada: el mismo
   * estado que la 0203 acababa de reparar a mano para dos usuarios, y que deja
   * el mensaje de WhatsApp al negocio sin dirección.
   *
   * La promoción va DESPUÉS del borrado y solo si el borrado no dio error: el
   * índice único parcial no admite dos predeterminadas a la vez, así que entre
   * las dos escrituras el orden es el que hace que quepan.
   */
  async function remove(id: string): Promise<boolean> {
    const session = await readSession()
    if (!session) return false
    const heredera = heirAfterRemoving(addresses, id)
    return afterWriting(removeAddress(session.userId, id, heredera?.id ?? null))
  }

  async function updateName(name: string) {
    const session = await readSession()
    if (!session) return
    await saveOwnName(session.userId, name)
    // El nombre también vive en `user_metadata`, que es de donde sale el
    // fallback mientras no haya fila de perfil: sin refrescar la copia cacheada,
    // un `reloadProfile()` posterior lo devolvería al valor viejo.
    sessionRef.current = { ...session, metaName: name }
    setProfile((p) => ({ ...p, name }))
  }

  /** Si no se pudo cerrar, la persona sigue dentro: se queda aquí y se le dice. */
  async function leave(close: () => Promise<SignOutResult>) {
    if (signingOut) return
    setSigningOut(true)
    setSignOutError(null)
    const result = await close()
    setSigningOut(false)
    // Lo que haya a medias de otra cuenta que entró no es suyo.
    if (result === 'ok' || result === 'pushesOn') clearOnboardingResume()
    if (result === 'error' || leavesNotice(result)) {
      setSignOutError(result)
      return
    }
    setLeft(true)
    router.replace('/')
  }

  async function signOut() {
    // Sale la cuenta que enseña esta pantalla.
    await leave(() => signOutDevice(sessionRef.current?.userId))
  }

  /**
   * Salida de emergencia (teléfono perdido). Confirma antes porque echa a la
   * persona de equipos que no tiene delante, incluido el que está usando.
   */
  async function signOutEverywhere() {
    const ok = confirm(
      '¿Cerrar sesión en TODOS los dispositivos?\n\n' +
        'Saldrás también de cualquier otro teléfono o navegador donde tengas la cuenta abierta, ' +
        'y esos equipos dejarán de recibir avisos de tus pedidos.',
    )
    if (!ok) return
    await leave(() => signOutEverywhereDevice(sessionRef.current?.userId))
  }

  return {
    ready,
    profile,
    addresses,
    orders,
    appeals,
    stats,
    progress,
    loadData,
    reloadProfile,
    setDefault,
    remove,
    updateName,
    otherAccountIn,
    /** Hay algo en marcha o un aviso que leer. */
    busy:
      signingOut ||
      left ||
      writing ||
      otherAccountIn ||
      (signOutError !== null && signOutError !== 'error'),
    deleteHref: deleteAccountHref(account),
    signOut,
    signOutEverywhere,
    signingOut,
    signOutError,
  }
}
