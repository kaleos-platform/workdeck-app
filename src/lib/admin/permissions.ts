// 운영자 메뉴 권한 정본(라벨·대표 href·순서). 클라이언트에서도 import 하므로 server-only 금지.
// enums.ts 는 Prisma 런타임 없이 상수만 가진 파일이라 클라이언트에서 안전하다.
import type { AdminPermission } from '@/generated/prisma/enums'

export type { AdminPermission }

export const ADMIN_PERMISSIONS: readonly {
  key: AdminPermission
  label: string
  href: string
}[] = [
  { key: 'USERS', label: '사용자', href: '/admin/users' },
  { key: 'SUBSCRIPTIONS', label: '구독 현황', href: '/admin/subscriptions' },
  { key: 'BILLING', label: '결제', href: '/admin/billing' },
  { key: 'DECKS', label: '업무 관리', href: '/admin/decks' },
  { key: 'LEADS', label: '도입 신청', href: '/admin/leads' },
  { key: 'FEEDBACK', label: '의견', href: '/admin/feedback' },
  { key: 'TEMPLATES', label: '템플릿', href: '/admin/templates' },
  { key: 'OPENING_MIGRATIONS', label: '오프닝 이전', href: '/admin/opening-migrations' },
  { key: 'INTEGRATIONS', label: '플랫폼 연동', href: '/admin/integrations' },
  { key: 'RECOVERY', label: '복구 관리', href: '/admin/recovery' },
  { key: 'ERRORS', label: '오류', href: '/admin/errors' },
  { key: 'NOTICES', label: '서비스 공지', href: '/admin/notices' },
  { key: 'OPERATORS', label: '운영자 권한', href: '/admin/operators' },
]

export const ALL_ADMIN_PERMISSIONS: AdminPermission[] = ADMIN_PERMISSIONS.map((p) => p.key)

export function adminPermissionLabel(key: AdminPermission): string {
  return ADMIN_PERMISSIONS.find((p) => p.key === key)?.label ?? key
}

export function visibleAdminNav(permissions: AdminPermission[]): { href: string; label: string }[] {
  return [
    { href: '/admin', label: '대시보드' },
    ...ADMIN_PERMISSIONS.filter((p) => permissions.includes(p.key)).map(({ href, label }) => ({
      href,
      label,
    })),
  ]
}

// 대시보드 지표 카드 노출: 가입자 지표 = 사용자 권한, 매출·유료 지표 = 결제 또는 구독 권한.
export function visibleMetricGroups(permissions: AdminPermission[]): {
  users: boolean
  revenue: boolean
} {
  return {
    users: permissions.includes('USERS'),
    revenue: permissions.includes('BILLING') || permissions.includes('SUBSCRIPTIONS'),
  }
}
