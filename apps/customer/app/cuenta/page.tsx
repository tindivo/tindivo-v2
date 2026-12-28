'use client'

import { ScreenHeader } from '@tindivo/ui'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { AddressSheet } from '@/components/address-sheet'
import { PhoneGateModal } from '@/components/gates/phone-gate-modal'
import { SwitchAccountScreen } from '@/components/switch-account'
import { AccountMenu } from '@/features/account/components/account-menu'
import { AccountSkeleton } from '@/features/account/components/account-skeleton'
import { AccountToast } from '@/features/account/components/account-toast'
import { AddressesList } from '@/features/account/components/addresses-list'
import { ProfileEditSheet } from '@/features/account/components/profile-edit-sheet'
import { ProfileHero } from '@/features/account/components/profile-hero'
import { QuickActionsGrid } from '@/features/account/components/quick-actions-grid'
import { RecentOrdersPreview } from '@/features/account/components/recent-orders-preview'
import { SecurityNotices } from '@/features/account/components/security-notices'
import { SignedOutNotice } from '@/features/account/components/signed-out-notice'
import { useAccountPage } from '@/features/account/hooks/use-account-page'
import type { Address } from '@/features/account/types'
import { frameFallback } from '@/lib/address-record'
import { NOT_SENT } from '@/lib/api'
import { type ScreenAccount, useScreenAccount } from '@/lib/session-account'
import { leavesNotice, SIGN_OUT_MESSAGE } from '@/lib/sign-out'

/** Con otra cuenta en el navegador se monta de nuevo: ni lo cargado ni lo que llegue tarde pasa de una a otra. */
export default function CuentaPage() {
  const router = useRouter()
  const screen = useScreenAccount()
  if (screen.account === undefined) {
    return (
      <main className="mx-auto min-h-dvh max-w-[768px] bg-surface pb-6 lg:max-w-[880px]">
        <ScreenHeader title="Mi cuenta" onBack={() => router.push('/')} />
        <AccountSkeleton />
      </main>
    )
  }
  return <Cuenta key={screen.account ?? ''} {...screen} account={screen.account} />
}

function Cuenta({
  account: owner,
  now,
  gone,
  hold,
}: ScreenAccount & {
  account: string | null
}) {
  const router = useRouter()
  const {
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
    busy,
    deleteHref,
    signOut,
    signOutEverywhere,
    signingOut,
    signOutError,
  } = useAccountPage(owner)
  const [editing, setEditing] = useState<Address | 'new' | null>(null)
  const [editingProfile, setEditingProfile] = useState(false)
  const [verifyingPhone, setVerifyingPhone] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  // Una hoja abierta dice ella que no se envió. Sin nadie dentro no hay nada que esperar: a entrar.
  const waiting = busy || (now !== null && (editing !== null || editingProfile || verifyingPhone))
  useEffect(() => {
    hold(waiting)
    return () => hold(false)
  }, [hold, waiting])

  async function handleUpdateName(name: string) {
    await updateName(name)
    setToast('Perfil actualizado')
  }

  async function handleDelete() {
    if (editing && editing !== 'new') {
      if (await remove(editing.id)) setToast('Dirección eliminada')
    }
  }

  async function handleSetDefault(id: string) {
    if (await setDefault(id)) setToast('Dirección predeterminada actualizada')
  }

  if (otherAccountIn) {
    return <SwitchAccountScreen message={NOT_SENT} owner={owner} next="/cuenta" />
  }

  // Ya salió, y tiene que alcanzar a leerlo: queda hasta que toque.
  if (signOutError && leavesNotice(signOutError)) {
    return <SignedOutNotice message={SIGN_OUT_MESSAGE[signOutError]} />
  }

  return (
    <main className="mx-auto min-h-dvh max-w-[768px] bg-surface pb-6 lg:max-w-[880px]">
      <ScreenHeader title="Mi cuenta" onBack={() => router.push('/')} />

      {!ready || gone ? (
        <AccountSkeleton />
      ) : (
        <div className="px-4 pt-2">
          <SecurityNotices />
          <ProfileHero
            name={profile.name}
            email={profile.email}
            phone={profile.phone}
            phoneVerified={Boolean(profile.phone && profile.phone_verified_at)}
            progress={progress}
            onEdit={() => setEditingProfile(true)}
            onVerifyPhone={() => setVerifyingPhone(true)}
            onAddAddress={() => setEditing('new')}
          />

          <QuickActionsGrid stats={stats} appeals={appeals} />

          <AddressesList
            addresses={addresses}
            onAdd={() => setEditing('new')}
            onEdit={setEditing}
            onSetDefault={handleSetDefault}
          />

          <RecentOrdersPreview orders={orders} />

          <AccountMenu
            deleteHref={deleteHref}
            onSignOut={signOut}
            onSignOutEverywhere={signOutEverywhere}
            signingOut={signingOut}
            signOutError={signOutError && SIGN_OUT_MESSAGE[signOutError]}
          />
        </div>
      )}

      {editing && (
        <AddressSheet
          owner={owner}
          address={editing === 'new' ? null : editing}
          isFirst={addresses.length === 0}
          frameAt={frameFallback(addresses)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            loadData()
            setToast(editing === 'new' ? 'Dirección añadida' : 'Dirección guardada')
          }}
          onDelete={
            editing !== 'new'
              ? () => {
                  void handleDelete()
                  setEditing(null)
                }
              : undefined
          }
        />
      )}

      {editingProfile && (
        <ProfileEditSheet
          owner={owner}
          name={profile.name}
          onClose={() => setEditingProfile(false)}
          onSave={handleUpdateName}
        />
      )}

      {verifyingPhone && (
        <PhoneGateModal
          owner={owner}
          onComplete={async () => {
            setVerifyingPhone(false)
            await reloadProfile()
            setToast('Celular verificado con éxito')
          }}
          onClose={() => setVerifyingPhone(false)}
        />
      )}

      {toast && <AccountToast message={toast} onDone={() => setToast(null)} />}
    </main>
  )
}
