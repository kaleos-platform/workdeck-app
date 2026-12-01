import { redirect } from 'next/navigation'
import { INQUIRY_BASE_PATH } from '@/lib/deck-routes'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { InquiryFormsList } from '@/components/inquiry/inquiry-forms-list'

export default async function InquiryFormsPage() {
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in ctx || !hasRole(ctx.role, 'ADMIN')) redirect(INQUIRY_BASE_PATH)
  const canAdmin = true
  return (
    <div className="space-y-4 p-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">폼 관리</h1>
        <p className="text-sm text-muted-foreground">
          문의 폼을 만들고 홈페이지에 삽입할 코드를 복사합니다.
        </p>
      </div>
      <InquiryFormsList canAdmin={canAdmin} />
    </div>
  )
}
