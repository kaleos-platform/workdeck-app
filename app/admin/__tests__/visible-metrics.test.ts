import { visibleMetricGroups } from '@/lib/admin/permissions'

describe('visibleMetricGroups', () => {
  it('권한 0개면 지표를 하나도 보이지 않는다', () => {
    expect(visibleMetricGroups([])).toEqual({ users: false, revenue: false })
  })

  it('USERS 는 가입자 지표만', () => {
    expect(visibleMetricGroups(['USERS'])).toEqual({ users: true, revenue: false })
  })

  it.each([['BILLING'], ['SUBSCRIPTIONS']] as const)('%s 는 매출·유료 지표', (p) => {
    expect(visibleMetricGroups([p])).toEqual({ users: false, revenue: true })
  })

  it('관련 없는 권한만 있으면 아무것도 안 보인다', () => {
    expect(visibleMetricGroups(['ERRORS', 'OPERATORS', 'TEMPLATES'])).toEqual({
      users: false,
      revenue: false,
    })
  })
})
