import { EnvBanner } from '@tindivo/ui'
import { GeistSans } from 'geist/font/sans'
import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import type { CSSProperties, ReactNode } from 'react'
import { DiscardedDeliveriesNotice } from '@/components/discarded-deliveries-notice'
import { OfflineBanner } from '@/components/offline-banner'
import { InstallBanner } from '@/components/pwa/install-banner'
import { RegisterSW } from '@/components/pwa/register-sw'
import { SessionBoundary } from '@/components/session-boundary'
import { SessionScopeBinder } from '@/components/session-scope-binder'
import { TransferWatcher } from '@/components/transfers/transfer-watcher'
import './globals.css'

// Tipografía unificada del design system Tindivo:
// - Geist para display, body y labels (única familia de interfaz).
// - JetBrains Mono solo para datos técnicos (IDs, precios, tiempos).
//
// Las fuentes se sirven desde el propio build, sin pedirlas a Google: antes
// el módulo de Google de Next las descargaba al compilar y, si la red fallaba, el build
// (y las previews) se caían. Geist viene del paquete `geist` (su variable es
// `--font-geist-sans`; más abajo se enlaza a `--font-geist`, que es la que lee
// `theme.css`). JetBrains Mono viene de `@fontsource-variable/jetbrains-mono`
// (licencia OFL), subconjunto latin.
const jetbrains = localFont({
  src: '../node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2',
  weight: '400 700',
  variable: '--font-jetbrains',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Tindivo · Motorizado',
  description: 'Panel del motorizado en Tindivo',
  manifest: '/manifest.webmanifest',
  applicationName: 'Tindivo Moto',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Tindivo Moto',
  },
  icons: {
    icon: [
      { url: '/favicon.ico' },
      { url: '/icon-192x192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512x512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  formatDetection: { telephone: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  viewportFit: 'cover',
  themeColor: '#F97316',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="es"
      className={`${GeistSans.variable} ${jetbrains.variable}`}
      style={{ '--font-geist': 'var(--font-geist-sans)' } as CSSProperties}
    >
      <head>
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-title" content="Tindivo Moto" />
        {/* Material Symbols Rounded — subset variable auto-hospedado (103 KB).
            Un solo archivo con los cuatro ejes, así que basta un preload. El
            porqué de no usar el CDN está en `public/fonts/material-symbols.css`;
            en corto: por la URL que había, el prop `filled` no funcionaba, y
            arreglarlo contra el CDN costaba 5.2 MB. Además esto es local, y
            esta app se abre con la señal del pueblo. */}
        <link rel="preload" as="style" href="/fonts/material-symbols.css" />
        <link
          rel="preload"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
          href="/fonts/material-symbols-rounded.woff2"
        />
        <link rel="stylesheet" href="/fonts/material-symbols.css" />
      </head>
      <body className="min-h-dvh bg-surface font-sans text-ink antialiased">
        {/* Primero el service worker: push, avisos e instalación dependen de
            que esté registrado. */}
        <RegisterSW />
        {/* De quién es el estado local de la sesión (`lib/session-scope.ts`). */}
        <SessionScopeBinder />
        {/* Todo lo que es de una cuenta se remonta entero con ella: de A a B no
            pasa nada de A (`components/session-boundary.tsx`, D-005). */}
        <SessionBoundary>
          <div className="contents">
            <EnvBanner />
            <OfflineBanner />
            <DiscardedDeliveriesNotice />
            <TransferWatcher />
          </div>
          {children}
        </SessionBoundary>
        <InstallBanner />
      </body>
    </html>
  )
}
