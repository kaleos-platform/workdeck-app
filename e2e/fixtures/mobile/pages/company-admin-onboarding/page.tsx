'use client'

import { OnboardingWizard } from '@/components/company-admin/onboarding/onboarding-wizard'

// CI 사본에서만 실제 마법사를 렌더한다. 저장 API 는 테스트가 가로챈다.
export default function CompanyAdminOnboardingFixture() {
  return <OnboardingWizard />
}
