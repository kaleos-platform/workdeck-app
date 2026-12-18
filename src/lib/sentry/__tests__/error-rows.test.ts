/**
 * @jest-environment node
 */
const listIssues = jest.fn()
const listComments = jest.fn()
const listRecentIssues = jest.fn()
jest.mock('server-only', () => ({}))
jest.mock('@/lib/sentry/api', () => ({
  listIssues: (...a: unknown[]) => listIssues(...a),
  listComments: (...a: unknown[]) => listComments(...a),
  listRecentIssues: (...a: unknown[]) => listRecentIssues(...a),
}))

import { buildErrorRows } from '../error-rows'
import { urgentNote } from '../autofix-sig'

beforeEach(() => {
  jest.clearAllMocks()
  process.env.SENTRY_AUTOFIX_NOTE_SECRET = 's'.repeat(40)
  listRecentIssues.mockResolvedValue({ issues: [], truncated: false })
})

const ID = '20261125-043000-ab12-WEB-1A'
const SHA = '0123456789abcdef'
const issue = (id: string, over = {}) => ({
  id,
  shortId: id,
  title: id,
  culprit: '',
  permalink: '',
  count: 1,
  userCount: 1,
  firstSeen: '',
  lastSeen: '',
  numComments: 0,
  service: 'web',
  ...over,
})

it('승인 대기 행이 우선순위보다 먼저 오고 limit 로 자르지 않을 수 있다', async () => {
  const p1 = Array.from({ length: 30 }, (_, i) => issue(`p${i}`, { numComments: 1, userCount: 9 }))
  const ap = issue('ap', { numComments: 1, userCount: 0 })
  listIssues.mockImplementation(async (s: string) => (s === 'web' ? [...p1, ap] : []))
  listComments.mockImplementation(async (id: string) =>
    id === 'ap'
      ? [
          {
            text: `autofix:ready id=${ID} sha=${SHA} files=1 lines=1 verify=ok review=approve`,
            dateCreated: '2026-11-25T01:00:00Z',
          },
        ]
      : [{ text: 'autofix:triage p=P1 cat=data-loss act=fix', dateCreated: '2026-11-25T01:00:00Z' }]
  )
  const limited = await buildErrorRows('all')
  expect(limited.rows).toHaveLength(25)
  expect(limited.rows[0].id).toBe('ap')
  expect((await buildErrorRows('all', Infinity)).rows).toHaveLength(31)
})

describe('긴급', () => {
  const now = new Date().toISOString()
  const urgentComments = (id: string) => [{ text: urgentNote(id, 'admin'), dateCreated: now }]

  it('활성 긴급 P3 행이 비긴급 P1 행보다 앞', async () => {
    const a = issue('p1', { numComments: 1, lastSeen: now })
    const b = issue('u3', { numComments: 2, lastSeen: now, userCount: 0 })
    listIssues.mockImplementation(async (s: string) => (s === 'web' ? [a, b] : []))
    listComments.mockImplementation(async (id: string) =>
      id === 'u3'
        ? [
            ...urgentComments('u3'),
            { text: 'autofix:triage p=P3 cat=noise act=ignore', dateCreated: now },
          ]
        : [{ text: 'autofix:triage p=P1 cat=data-loss act=fix', dateCreated: now }]
    )
    const { rows } = await buildErrorRows('all')
    expect(rows.map((r) => r.id)).toEqual(['u3', 'p1'])
    expect(rows[0].urgent.active).toBe(true)
    expect(rows[1].urgent.active).toBe(false)
  })

  it('상위 목록(listIssues) 밖 이슈가 활성 긴급이면 포함, 메모 없는 이슈는 조회 안 함', async () => {
    const extra = issue('x26', { numComments: 1, lastSeen: now })
    const quiet = issue('q', { numComments: 0, lastSeen: now })
    listIssues.mockImplementation(async (s: string) =>
      s === 'web' ? [issue('m', { lastSeen: now })] : []
    )
    listRecentIssues.mockImplementation(async (s: string) =>
      s === 'web'
        ? { issues: [issue('m'), extra, quiet], truncated: true }
        : { issues: [], truncated: false }
    )
    listComments.mockImplementation(async (id: string) => urgentComments(id))
    const r = await buildErrorRows('all')
    expect(r.rows.map((x) => x.id).sort()).toEqual(['m', 'x26'])
    expect(r.urgentTruncated).toBe(true)
    expect(listComments).not.toHaveBeenCalledWith('q')
  })

  it('활성 긴급 행은 limit 으로 자르지 않는다', async () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      issue(`u${i}`, { numComments: 1, lastSeen: now })
    )
    listIssues.mockImplementation(async (s: string) => (s === 'web' ? many : []))
    listComments.mockImplementation(async (id: string) => urgentComments(id))
    const r = await buildErrorRows('web')
    expect(r.rows).toHaveLength(30)
  })

  it('최근 이슈 조회 실패면 urgentTruncated', async () => {
    listIssues.mockResolvedValue([])
    listRecentIssues.mockRejectedValue(new Error('boom'))
    const r = await buildErrorRows('web')
    expect(r.urgentTruncated).toBe(true)
  })

  it('추가 후보 25건이면 추가 조회는 20건까지, urgentTruncated', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      issue(`e${i}`, { numComments: 1, lastSeen: now })
    )
    listIssues.mockResolvedValue([])
    listRecentIssues.mockImplementation(async (s: string) => ({
      issues: s === 'web' ? many : [],
      truncated: false,
    }))
    listComments.mockImplementation(async (id: string) => urgentComments(id))
    const r = await buildErrorRows('all', Infinity)
    expect(listComments).toHaveBeenCalledTimes(20)
    expect(r.rows).toHaveLength(20)
    expect(r.urgentTruncated).toBe(true)
  })
})
