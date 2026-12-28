import Link from 'next/link'

/** Ya se salió de la cuenta y falta algo por saber: toda la pantalla, sin datos suyos y sin plazo. */
export function SignedOutNotice({ message }: { message: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-[480px] flex-col items-center justify-center px-6 text-center">
      <div role="alert" className="w-full">
        <p className="font-semibold text-[17px] text-ink leading-snug">{message}</p>
        <Link
          href="/entrar?next=/cuenta"
          className="mt-6 flex min-h-12 w-full items-center justify-center rounded-2xl bg-brand px-5 font-semibold text-[16px] text-white"
        >
          Entrar
        </Link>
      </div>
    </main>
  )
}
