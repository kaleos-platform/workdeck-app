import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { resolveDeckContext } from '@/lib/api-helpers'
import { hasRole } from '@/lib/auth/roles'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { InquiryHome } from '@/components/inquiry/inquiry-home'

export default async function InquiryHomePage() {
  const ctx = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in ctx) redirect('/my-deck')
  return (
    <div className="space-y-4 p-6">
      <h1 className="text-2xl font-bold tracking-tight">문의 현황</h1>
      <Suspense>
        <InquiryHome canAdmin={hasRole(ctx.role, 'ADMIN')} />
      </Suspense>
    </div>
  )
}
