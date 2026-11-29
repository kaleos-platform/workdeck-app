import { redirect } from 'next/navigation'
import { INQUIRY_BASE_PATH } from '@/lib/deck-routes'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { InquiryFormEditor } from '@/components/inquiry/inquiry-form-editor'

export default async function InquiryFormEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in ctx || !hasRole(ctx.role, 'ADMIN')) redirect(INQUIRY_BASE_PATH)
  const canAdmin = true
  return (
    <div className="space-y-4 p-6">
      <InquiryFormEditor formId={id} canAdmin={canAdmin} />
    </div>
  )
}
