import { redirect } from 'next/navigation'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { INQUIRY_FORMS_PATH } from '@/lib/deck-routes'
import { InquiryFormEditor } from '@/components/inquiry/inquiry-form-editor'

export default async function NewInquiryFormPage() {
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in ctx || !hasRole(ctx.role, 'ADMIN')) redirect(INQUIRY_FORMS_PATH)
  return (
    <div className="space-y-4 p-6">
      <InquiryFormEditor formId={null} canAdmin />
    </div>
  )
}
