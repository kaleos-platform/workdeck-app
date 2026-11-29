import { visibleAdminNav } from '@/lib/admin/permissions'

describe('visibleAdminNav', () => {
  it('권한 순서가 아니라 정본 순서로 대시보드 뒤에 붙는다', () => {
    expect(visibleAdminNav(['ERRORS', 'USERS'])).toEqual([
      { href: '/admin', label: '대시보드' },
      { href: '/admin/users', label: '사용자' },
      { href: '/admin/errors', label: '오류' },
    ])
  })

  it('빈 배열이면 대시보드만', () => {
    expect(visibleAdminNav([])).toEqual([{ href: '/admin', label: '대시보드' }])
  })
})
