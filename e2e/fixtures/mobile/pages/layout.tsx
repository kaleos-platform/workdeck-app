import { Suspense, type ReactNode } from 'react'

// DeckShell의 본문 폭과 스크롤 경계를 재현한다. CI 사본에서만 라우트로 복사된다.
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <main className="h-dvh overflow-y-auto">
      <div className="p-4 md:p-8">
        <Suspense>{children}</Suspense>
      </div>
    </main>
  )
}
