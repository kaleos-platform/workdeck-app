'use client'

import { useSearchParams } from 'next/navigation'
import { ApprovalIndicatorProvider } from '@/components/layout/approval-indicator-provider'
import { HeaderContent } from '@/components/layout/header'
import { MobileNavigation } from '@/components/layout/mobile-navigation'

// CI 사본에서만 가상 사용자로 실제 헤더와 모바일 트리거를 렌더한다.
export default function ApprovalFixture() {
  const hub = useSearchParams().get('hub') === '1'
  const variant = hub ? 'workdeck' : 'seller-hub'
  return (
    <ApprovalIndicatorProvider enabled hub={hub}>
      <div className="fixed inset-0 flex bg-background">
        <aside className="hidden w-64 shrink-0 bg-zinc-950 p-6 text-white md:block">
          {hub ? '내 워크덱' : '브랜드 운영'}
        </aside>
        <div className="min-w-0 flex-1">
          <div className="flex items-center border-b md:block md:border-0">
            <MobileNavigation variant={variant} />
            <div className="min-w-0 flex-1">
              <HeaderContent
                variant={variant}
                email="member@example.test"
                name="가상 사용자"
                signOut={() => {}}
              />
            </div>
          </div>
          <div className="space-y-4 p-4 md:p-8">
            <h1 className="text-2xl font-bold tracking-tight">
              {hub ? '내 워크덱' : '브랜드 운영'}
            </h1>
            <div className="rounded-lg border p-4">
              <h2 className="text-sm font-medium">상품 현황 (최근 30일)</h2>
              {['클래식 머그 2P', '우드 트레이', '리필 키트'].map((name, i) => (
                <div className="mt-4 flex justify-between border-t pt-4 text-sm" key={name}>
                  <span>{name}</span>
                  <span>{[105, 72, 58][i]}건</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </ApprovalIndicatorProvider>
  )
}
