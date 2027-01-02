'use client'

import { Suspense } from 'react'
import { DocumentsView } from '@/components/company-admin/documents/documents-view'

// CI 사본에서만 서류함을 렌더한다 — API 응답은 e2e 가 흉내 낸다(PRD S3 가상 법인).
export default function CompanyAdminDocumentsFixture() {
  return (
    <Suspense>
      <DocumentsView spaceId="fixture-space" companyName="주식회사 온결" />
    </Suspense>
  )
}
