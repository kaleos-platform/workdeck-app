import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { INQUIRY_BASE_PATH } from '@/lib/deck-routes'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { InquiryKnowledge } from '@/components/inquiry/inquiry-knowledge'

export default async function InquiryKnowledgePage() {
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in ctx || !hasRole(ctx.role, 'ADMIN')) redirect(INQUIRY_BASE_PATH)
  return (
    <div className="space-y-4 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">응대 지식</h1>
        <p className="text-sm text-muted-foreground">
          고객 대화창 AI는 공개 FAQ로만 답하고, 답장 초안은 둘 다 씁니다.
        </p>
      </div>
      <Suspense>
        <InquiryKnowledge />
      </Suspense>
    </div>
  )
}
