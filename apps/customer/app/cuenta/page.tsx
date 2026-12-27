'use client'

import { ScreenHeader } from '@tindivo/ui'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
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
import { useAccountPage } from '@/features/account/hooks/use-account-page'
import type { Address } from '@/features/account/types'
import { frameFallback } from '@/lib/address-record'
import { NOT_SENT } from '@/lib/api'

export default function CuentaPage() {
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
    owner,
    otherAccountIn,
    deleteHref,
    signOut,
    signOutEverywhere,
    signingOut,
    signOutError,
  } = useAccountPage()
  const [editing, setEditing] = useState<Address | 'new' | null>(null)
  const [editingProfile, setEditingProfile] = useState(false)
  const [verifyingPhone, setVerifyingPhone] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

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

  return (
    <main className="mx-auto min-h-dvh max-w-[768px] bg-surface pb-6 lg:max-w-[880px]">
      <ScreenHeader title="Mi cuenta" onBack={() => router.push('/')} />

      {!ready ? (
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
            signOutError={signOutError}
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
