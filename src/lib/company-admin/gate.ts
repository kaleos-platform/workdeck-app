import { hasRole, type Role } from '@/lib/auth/roles'
import { COMPANY_ADMIN_ONBOARDING_PATH } from '@/lib/deck-routes'

/** 서류함 첫 진입 — 프로필이 없고 작성 권한이 있으면 온보딩으로. */
export function onboardingRedirect(profileExists: boolean, role: Role): string | null {
  return !profileExists && hasRole(role, 'ADMIN') ? COMPANY_ADMIN_ONBOARDING_PATH : null
}
