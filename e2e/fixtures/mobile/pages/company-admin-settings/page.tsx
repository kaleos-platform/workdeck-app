'use client'

import { useSearchParams } from 'next/navigation'
import { CompanyTypeForm } from '@/components/company-admin/settings/company-type-form'

// CI 사본에서만 가상 법인(PRD S3)으로 설정 폼을 렌더한다.
export default function CompanyAdminSettingsFixture() {
  return (
    <CompanyTypeForm
      canEdit={useSearchParams().get('role') !== 'member'}
      company={{ name: '주식회사 온결', businessNumber: '123-81-45678' }}
      initialProfile={{
        entityType: 'STOCK',
        taxType: 'GENERAL',
        fiscalYearEndMonth: 12,
        hasEmployees: 'YES',
        hasWithholdingPayments: 'YES',
        withholdingSemiAnnual: 'UNKNOWN',
        sincereFilingTarget: 'UNKNOWN',
        prevPeriodSupplyOver150M: 'YES',
        eTaxInvoiceRequired: null,
      }}
    />
  )
}
