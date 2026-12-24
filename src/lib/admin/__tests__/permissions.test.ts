import { AdminPermission } from '@/generated/prisma/enums'
import { ADMIN_PERMISSIONS, ALL_ADMIN_PERMISSIONS, adminPermissionLabel } from '../permissions'

describe('admin permissions', () => {
  it('key 집합이 Prisma enum(철거된 FEEDBACK 제외)과 정확히 같고 중복이 없다', () => {
    const keys = ADMIN_PERMISSIONS.map((p) => p.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect([...keys].sort()).toEqual(
      Object.values(AdminPermission)
        .filter((k) => k !== 'FEEDBACK')
        .sort()
    )
    expect(keys).toHaveLength(12)
    expect(ALL_ADMIN_PERMISSIONS).toEqual(keys)
  })

  it('href 는 모두 /admin/ 으로 시작한다', () => {
    for (const p of ADMIN_PERMISSIONS) expect(p.href.startsWith('/admin/')).toBe(true)
  })

  it('라벨 조회', () => {
    expect(adminPermissionLabel('OPERATORS')).toBe('운영자 권한')
    expect(adminPermissionLabel('NOTICES')).toBe('서비스 공지')
  })
})
