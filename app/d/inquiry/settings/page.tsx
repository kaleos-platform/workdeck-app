import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { INQUIRY_BASE_PATH } from '@/lib/deck-routes'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { InquirySettings } from '@/components/inquiry/inquiry-settings'

export default async function InquirySettingsPage() {
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in ctx || !hasRole(ctx.role, 'ADMIN')) redirect(INQUIRY_BASE_PATH)
  return (
    <div className="space-y-4 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">응대 설정</h1>
        <p className="text-sm text-muted-foreground">
          AI 답장 초안, 문의 분류, 브랜드별 응대 내용을 정합니다.
        </p>
      </div>
      <Suspense>
        <InquirySettings />
      </Suspense>
    </div>
  )
}
