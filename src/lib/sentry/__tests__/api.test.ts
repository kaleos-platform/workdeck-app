/**
 * @jest-environment node
 */
jest.mock('server-only', () => ({}))

import { noteSig, urgentNote, urgentClearNote, urgentRequestNote } from '../autofix-sig'
import {
  listComments,
  listRecentIssues,
  listIssues30d,
  getResolvedTimes,
  safePermalink,
} from '../api'

const ID = '20261125-043000-ab12-WEB-1A'
const SHA = '0123456789abcdef'
const KEY = 'k'.repeat(40)
const mockFetch = jest.fn()
const mk = (text: string) => ({ data: { text }, dateCreated: '2026-11-25T00:00:00Z' })
const ready = (sig: string) =>
  `autofix:ready id=${ID} sha=${SHA} files=1 lines=2 verify=ok review=approve${sig}`

beforeEach(() => {
  process.env.SENTRY_AUTOFIX_NOTE_SECRET = KEY
  global.fetch = mockFetch as unknown as typeof fetch
})

function serve(texts: string[]) {
  mockFetch.mockResolvedValue({ ok: true, json: async () => texts.map(mk) })
  return listComments('99').then((r) => r.map((c) => c.text))
}

describe('listComments 서명 검증', () => {
  it('올바른 서명의 ready·approve 는 유지, 다른 노트는 그대로', async () => {
    const r = ready(` sig=${noteSig('ready', '99', ID, SHA)}`)
    const a = `autofix:approve id=${ID} sha=${SHA} by=admin sig=${noteSig('approve', '99', ID, SHA)}`
    expect(await serve([r, a, 'autofix:request', '메모'])).toEqual([
      r,
      a,
      'autofix:request',
      '메모',
    ])
  })

  it('틀린·없는·다른 이슈용 서명은 버린다', async () => {
    const other = ready(` sig=${noteSig('ready', '100', ID, SHA)}`)
    const wrongKind = `autofix:approve id=${ID} sha=${SHA} by=admin sig=${noteSig('ready', '99', ID, SHA)}`
    expect(
      await serve([
        ready(` sig=${'0'.repeat(32)}`),
        ready(''),
        ready(' sig=short'),
        other,
        wrongKind,
        'autofix:skip',
      ])
    ).toEqual(['autofix:skip'])
  })

  it('preview 는 sha:issue 서명이 맞을 때만 유지, 번호 변조는 버린다', async () => {
    const pv = (issue: number, signed = 12) =>
      `autofix:preview id=${ID} sha=${SHA} issue=${issue} sig=${noteSig('preview', '99', ID, `${SHA}:${signed}`)}`
    expect(await serve([pv(12), pv(13, 12)])).toEqual([pv(12)])
  })

  it('키가 없으면 ready·approve 모두 버린다', async () => {
    const r = ready(` sig=${noteSig('ready', '99', ID, SHA)}`)
    delete process.env.SENTRY_AUTOFIX_NOTE_SECRET
    expect(await serve([r, 'autofix:request'])).toEqual(['autofix:request'])
  })

  it('32자 미만 키는 없는 것으로 본다', async () => {
    const r = ready(` sig=${noteSig('ready', '99', ID, SHA)}`)
    process.env.SENTRY_AUTOFIX_NOTE_SECRET = 'short'
    expect(await serve([r])).toEqual([])
  })
})

describe('분석 노트 서명 검증', () => {
  const N = '20261127-010203-0a1b2c3d'
  const sha16 = 'b0c208ff7cedfa83'
  const req = (sig: string) => `autofix:analyze-request id=${N} by=admin sig=${sig}`
  const done = (sig: string) =>
    `autofix:analyzed id=${N} verdict=fix conf=mid auto=yes issue=42 sig=${sig}`

  it('공통 시험 벡터 (러너와 동일 값)', () => {
    process.env.SENTRY_AUTOFIX_NOTE_SECRET = 's'.repeat(32)
    expect(noteSig('analyze-request', '123', N, '0000000000000000')).toBe(
      '155d3594dcb210d2680723039428b67f'
    )
    expect(noteSig('analyzed', '123', N, sha16)).toBe('d4bf32eff2a54bcd4dea39f26de7ffbc')
  })

  it('서명이 맞는 analyze-request·analyzed 만 유지 (analyzing·analyze-failed 는 서명 없이 통과)', async () => {
    process.env.SENTRY_AUTOFIX_NOTE_SECRET = 's'.repeat(32)
    const ok = [req('155d3594dcb210d2680723039428b67f'), done('d4bf32eff2a54bcd4dea39f26de7ffbc')]
    const ing = `autofix:analyzing id=${N} until=2026-11-27T02:00:00Z`
    const failed = 'autofix:analyze-failed gate'
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => [...ok, ing, failed].map((t) => ({ data: { text: t }, dateCreated: 'x' })),
    })
    const r = (await listComments('123')).map((c) => c.text)
    expect(r).toEqual([...ok, ing, failed])
  })

  it('틀린 서명·내용 변조(판정 바꿈)·다른 이슈는 버린다', async () => {
    process.env.SENTRY_AUTOFIX_NOTE_SECRET = 's'.repeat(32)
    const sigDone = 'd4bf32eff2a54bcd4dea39f26de7ffbc'
    expect(
      await serveFor('123', [
        req('0'.repeat(32)),
        req(''),
        done(sigDone).replace('verdict=fix', 'verdict=ignore'),
        done(sigDone).replace('issue=42', 'issue=43'),
        req('155d3594dcb210d2680723039428b67f') + 'x',
      ])
    ).toEqual([])
    expect(await serveFor('124', [req('155d3594dcb210d2680723039428b67f')])).toEqual([])
  })
})

function serveFor(issueId: string, texts: string[]) {
  mockFetch.mockResolvedValue({ ok: true, json: async () => texts.map(mk) })
  return listComments(issueId).then((r) => r.map((c) => c.text))
}

describe('긴급 노트 서명 검증', () => {
  it('서명 틀린 urgent·urgent-clear·urgent 요청은 버리고 정상은 유지', async () => {
    const z = '0'.repeat(32)
    const good = [
      urgentNote('99', 'admin'),
      urgentClearNote('99', 'runner'),
      urgentRequestNote('99'),
      'autofix:request',
    ]
    const bad = [
      `autofix:urgent since=2026-12-18T00:00:00.000Z by=admin sig=${z}`,
      `autofix:urgent-clear at=2026-12-18T00:00:00.000Z by=admin sig=${z}`,
      `autofix:request urgent id=20261218-010203-0a1b2c3d sig=${z}`,
    ]
    expect(await serveFor('99', [...bad, ...good])).toEqual(good)
  })
  it('서명 없는 일반 `autofix:request urgent`(id= 없음)는 통과', async () => {
    expect(await serveFor('99', ['autofix:request urgent'])).toEqual(['autofix:request urgent'])
  })
})

describe('listRecentIssues', () => {
  const raw = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: String(i),
      shortId: `S-${i}`,
      title: 't',
      permalink: 'p',
      count: '3',
      userCount: 1,
      firstSeen: 'a',
      lastSeen: 'b',
    }))
  it('lastSeen:-24h·limit=100 쿼리, 100건이면 truncated', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => raw(100) })
    const r = await listRecentIssues('worker')
    const url = decodeURIComponent(String(mockFetch.mock.calls.at(-1)![0])).replace(/\+/g, ' ')
    expect(url).toContain('lastSeen:-24h')
    expect(url).toContain(' service:worker')
    expect(url).toContain('limit=100')
    expect(url).toContain('statsPeriod=24h')
    expect(r.truncated).toBe(true)
    expect(r.issues[0]).toMatchObject({ id: '0', count: 3, service: 'worker' })
  })
  it('99건이면 truncated 아님, web 은 !service:worker', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => raw(99) })
    const r = await listRecentIssues('web')
    expect(r.truncated).toBe(false)
    expect(decodeURIComponent(String(mockFetch.mock.calls.at(-1)![0]))).toContain('!service:worker')
  })
})

describe('PR 상태 노트 서명 검증', () => {
  const z = '0'.repeat(32)
  const mkPr = (kind: string, id: string, n: number) =>
    `autofix:${kind} pr=${n} sig=${noteSig(kind as 'merged', id, String(n), '0'.repeat(16))}`
  it.each(['pr-open', 'merged', 'pr-closed'])(
    '%s: 서명 맞으면 유지, 없음·0×32·다른 이슈·번호 변조는 버린다',
    async (k) => {
      const good = mkPr(k, '99', 12)
      expect(
        await serveFor('99', [
          good,
          `autofix:${k} pr=12`,
          `autofix:${k} pr=12 sig=${z}`,
          mkPr(k, '100', 12),
          good.replace('pr=12', 'pr=13'),
        ])
      ).toEqual([good])
    }
  )
  it('서명 없는 autofix:pr <url> 은 기존처럼 통과', async () => {
    const t = 'autofix:pr https://github.com/kaleos-platform/workdeck-app/pull/5'
    expect(await serveFor('99', [t])).toEqual([t])
  })
  it('러너 lib.mjs 와 같은 고정 벡터(키 k×40, 이슈 99, pr 12)', () => {
    expect(noteSig('pr-open', '99', '12', '0'.repeat(16))).toBe('1fe091f6a7f2b996e2e80ddf959d137f')
    expect(noteSig('merged', '99', '12', '0'.repeat(16))).toBe('aea7a7d6c45df87dd710bea6e2917388')
    expect(noteSig('pr-closed', '99', '12', '0'.repeat(16))).toBe(
      'b99982923f9bf78026a588ac0ec4d4ef'
    )
  })
})

describe('listIssues30d · getResolvedTimes', () => {
  it('쿼리에 lastSeen:-30d, is: 없음, status 매핑, 100건이면 truncated', async () => {
    const raw = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: String(i),
        shortId: `S-${i}`,
        title: 't',
        permalink: 'p',
        count: '3',
        firstSeen: 'a',
        lastSeen: 'b',
        status: i === 0 ? 'resolved' : i === 1 ? 'ignored' : 'unresolved',
      }))
    mockFetch.mockResolvedValue({ ok: true, json: async () => raw(100) })
    const r = await listIssues30d('worker')
    const url = decodeURIComponent(String(mockFetch.mock.calls.at(-1)[0]))
    expect(url).toContain('lastSeen:-30d')
    expect(url).not.toContain('is:')
    // 프로젝트 이슈 API 는 statsPeriod 로 '', '24h', '14d' 만 받는다(30d 는 400)
    expect(url).not.toMatch(/statsPeriod=(?!24h|14d)/)
    expect(r.issues.slice(0, 3).map((i) => i.status)).toEqual(['resolved', 'ignored', 'unresolved'])
    expect(r.truncated).toBe(true)
    mockFetch.mockResolvedValue({ ok: true, json: async () => raw(5) })
    expect((await listIssues30d('web')).truncated).toBe(false)
  })
  it('set_resolved* 만, 오름차순', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        activity: [
          { type: 'set_resolved_in_release', dateCreated: '2026-12-10T00:00:00Z' },
          { type: 'set_unresolved', dateCreated: '2026-12-09T00:00:00Z' },
          { type: 'note', dateCreated: '2026-12-08T00:00:00Z' },
          { type: 'set_resolved', dateCreated: '2026-12-01T00:00:00Z' },
        ],
      }),
    })
    expect(await getResolvedTimes('5')).toEqual(['2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z'])
  })
  it('429 는 status 가 붙은 오류', async () => {
    mockFetch.mockResolvedValue({ ok: false, status: 429, json: async () => ({}) })
    await expect(getResolvedTimes('5')).rejects.toMatchObject({ status: 429 })
  })
})

describe('safePermalink', () => {
  it('sentry.io https 만 허용, 나머지는 #', () => {
    expect(safePermalink('https://kaleos.sentry.io/issues/1/')).toBe(
      'https://kaleos.sentry.io/issues/1/'
    )
    expect(safePermalink('javascript:alert(1)')).toBe('#')
    expect(safePermalink('https://evil.com/sentry.io/')).toBe('#')
    expect(safePermalink('https://sentry.io.evil.com/')).toBe('#')
    expect(safePermalink(undefined)).toBe('#')
  })
})
