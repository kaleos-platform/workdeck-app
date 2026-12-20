/**
 * @jest-environment node
 */
jest.mock('server-only', () => ({}))

import { buildStatus, parsePrFacts, urgentEpisodes } from '../status-metrics'
import type { StatusIssue } from '../api'

const NOW = Date.parse('2026-12-20T00:00:00Z')
const H = 3_600_000
const D = 24 * H
const iso = (offset: number) => new Date(NOW - offset).toISOString()
const sig = 'a'.repeat(32)
const c = (text: string, dateCreated = iso(0)) => ({ text, dateCreated })
const urg = (since: string, by: 'runner' | 'admin' = 'runner') =>
  c(`autofix:urgent since=${since} by=${by} sig=${sig}`, since)
const clr = (at: string, by: 'runner' | 'admin' = 'runner') =>
  c(`autofix:urgent-clear at=${at} by=${by} sig=${sig}`, at)
const pr = (kind: string, n: number, at = iso(0)) => c(`autofix:${kind} pr=${n} sig=${sig}`, at)
const issue = (id: string, over: Partial<StatusIssue> = {}): StatusIssue => ({
  id,
  shortId: `W-${id}`,
  title: `t${id}`,
  culprit: '',
  permalink: `p${id}`,
  count: 1,
  userCount: 0,
  firstSeen: iso(5 * D),
  lastSeen: iso(D),
  numComments: 0,
  service: 'web',
  status: 'unresolved',
  ...over,
})

describe('parsePrFacts', () => {
  it('서명 상태 메모 없이 autofix:pr <url> 만 → 미검증, 번호 없음', () => {
    const r = parsePrFacts([c('autofix:pr https://github.com/x/y/pull/9')])
    expect(r).toEqual({ verified: [], unverified: true })
  })
  it('같은 번호 open 후 merged → merged 1개, 번호 2개 → 2개', () => {
    const r = parsePrFacts([
      pr('pr-open', 5, iso(2 * D)),
      pr('merged', 5, iso(D)),
      pr('pr-open', 6),
    ])
    expect(r.verified.map((v) => [v.pr, v.state]).sort()).toEqual([
      [5, 'merged'],
      [6, 'open'],
    ])
    expect(r.unverified).toBe(false)
  })
  it('merged 가 뒤늦은 open 보다 우선', () => {
    const r = parsePrFacts([pr('merged', 5, iso(2 * D)), pr('pr-open', 5, iso(D))])
    expect(r.verified[0].state).toBe('merged')
  })
  it('서명 상태가 있으면 legacy pr 은 미검증 아님', () => {
    const r = parsePrFacts([c('autofix:pr https://x/pull/5'), pr('pr-open', 5)])
    expect(r.unverified).toBe(false)
  })
})

describe('urgentEpisodes', () => {
  const s = iso(10 * D)
  const at = (ms: number) => new Date(Date.parse(s) + ms).toISOString()
  it('since → set_resolved 2h → 해결 2h', () => {
    expect(urgentEpisodes([urg(s)], [at(2 * H)], NOW)).toMatchObject([
      { outcome: 'resolved', ms: 2 * H },
    ])
  })
  it('admin 해제 30분 + set_resolved 2h → 30분', () => {
    const r = urgentEpisodes([urg(s), clr(at(H / 2), 'admin')], [at(2 * H)], NOW)
    expect(r).toMatchObject([{ outcome: 'resolved', ms: H / 2 }])
  })
  it('runner 해제만 → 자연 소멸', () => {
    expect(urgentEpisodes([urg(s), clr(at(25 * H))], [], NOW)).toMatchObject([{ outcome: 'faded' }])
  })
  it('since 이전 set_resolved 무시', () => {
    expect(urgentEpisodes([urg(s), clr(at(25 * H))], [at(-H)], NOW)[0].outcome).toBe('faded')
  })
  it('해제 없음 → 진행 중, resolvedTimes null → 확인 불가', () => {
    expect(urgentEpisodes([urg(s)], [], NOW)[0].outcome).toBe('ongoing')
    expect(urgentEpisodes([urg(s)], null, NOW)[0].outcome).toBe('unknown')
  })
  it('null 이어도 admin 해제가 있으면 해결', () => {
    expect(urgentEpisodes([urg(s), clr(at(H), 'admin')], null, NOW)[0]).toMatchObject({
      outcome: 'resolved',
      ms: H,
    })
  })
  it('여러 회차: 자연 소멸 → 해결 3h, 열린 회차 중 중복 urgent 무시', () => {
    const s1 = iso(10 * D)
    const s2 = iso(6 * D)
    const r = urgentEpisodes(
      [urg(s1), urg(iso(10 * D - H)), clr(iso(9 * D)), urg(s2)],
      [new Date(Date.parse(s2) + 3 * H).toISOString()],
      NOW
    )
    expect(r).toMatchObject([{ outcome: 'faded' }, { outcome: 'resolved', ms: 3 * H }])
    expect(r).toHaveLength(2)
  })
})

describe('buildStatus', () => {
  const build = (
    issues: StatusIssue[],
    comments: Record<string, ReturnType<typeof c>[]> = {},
    resolved: Record<string, string[] | null> = {}
  ) =>
    buildStatus({
      issues,
      comments: new Map(Object.entries(comments)),
      resolved: new Map(Object.entries(resolved)),
      now: NOW,
    })

  it('재발 이슈: 30일 안 해결 처리됨 포함, 현재 해결됨 제외, 재발 배지', () => {
    const v = build([issue('1')], {}, { '1': [iso(3 * D)] })
    expect(v.counts.resolvedIn30d.n).toBe(1)
    expect(v.counts.resolvedNow).toBe(0)
    expect(v.done[0]).toMatchObject({ relapsed: true })
  })
  it('regressed 미해결 이슈: 재발 배지, 30일 해결 처리됨 포함', () => {
    const v = build([issue('1', { substatus: 'regressed' })], {}, { '1': [iso(3 * D)] })
    expect(v.counts.resolvedIn30d.n).toBe(1)
    expect(v.done[0]).toMatchObject({ relapsed: true })
    expect(build([issue('2', { substatus: 'regressed' })]).done[0]).toMatchObject({
      relapsed: true,
    })
  })
  it('상세 대상(regressed·긴급)이 null 이면 complete=false', () => {
    expect(build([issue('1', { substatus: 'regressed' })]).counts.resolvedIn30d.complete).toBe(
      false
    )
    const v = build([issue('2')], { '2': [urg(iso(2 * D))] })
    expect(v.counts.resolvedIn30d.complete).toBe(false)
    expect(build([issue('3')]).counts.resolvedIn30d.complete).toBe(true)
  })
  it('오래 조용하다 오늘 해결: 처음 발생 아님, 해결 처리됨 포함', () => {
    const v = build(
      [issue('1', { status: 'resolved', firstSeen: iso(40 * D), lastSeen: iso(40 * D) })],
      {},
      { '1': [iso(0)] }
    )
    expect(v.counts.firstSeen30d).toBe(0)
    expect(v.counts.resolvedIn30d).toEqual({ n: 1, complete: true })
  })
  it('상세 미조회 해결 이슈 → complete false, 걸린 시간 없음', () => {
    const v = build([issue('1', { status: 'resolved' })])
    expect(v.counts.resolvedIn30d.complete).toBe(false)
    expect(v.done[0].durationMs).toBeUndefined()
  })
  it('31일 전 회차 제외', () => {
    const v = build([issue('1')], { '1': [urg(iso(31 * D))] }, { '1': [] })
    expect(v.urgent.episodes).toBe(0)
  })
  it('중앙값 1·2·3건', () => {
    const mk = (hs: number[]) => {
      const iss = hs.map((_, k) => issue(String(k)))
      const cm: Record<string, ReturnType<typeof c>[]> = {}
      const rs: Record<string, string[]> = {}
      hs.forEach((h, k) => {
        const s = iso(10 * D)
        cm[k] = [urg(s)]
        rs[k] = [new Date(Date.parse(s) + h * H).toISOString()]
      })
      return build(iss, cm, rs).urgent
    }
    expect(mk([2]).medianMs).toBe(2 * H)
    expect(mk([1, 3]).medianMs).toBe(2 * H)
    expect(mk([5, 1, 3]).medianMs).toBe(3 * H)
    expect(mk([5, 1, 3]).resolved).toBe(3)
  })
  it('PR 집계: 서명 사실만, 미검증은 따로', () => {
    const v = build([issue('1'), issue('2')], {
      '1': [c('autofix:pr https://x/pull/9')],
      '2': [pr('pr-open', 5), pr('merged', 5), pr('pr-closed', 6)],
    })
    expect(v.counts.prs).toEqual({ open: 0, merged: 1, closed: 1, unverified: 1 })
  })
  it('완료 목록: 미해결+autofix 메모 없음 제외, 최신순, 걸린 시간', () => {
    const s = iso(10 * D)
    const v = build(
      [
        issue('1'),
        issue('2', { status: 'resolved' }),
        issue('3', { status: 'ignored' }),
        issue('4', { status: 'resolved' }),
      ],
      { '4': [urg(s)] },
      {
        '2': [iso(2 * D)],
        '4': [new Date(Date.parse(s) + 4 * H).toISOString()],
      }
    )
    expect(v.done.map((r) => r.id)).not.toContain('1')
    expect(v.done.find((r) => r.id === '4')?.durationMs).toBe(4 * H)
    const t = v.done.map((r) => Date.parse(r.lastAt))
    expect([...t].sort((a, b) => b - a)).toEqual(t)
  })
  it('userCount 를 읽지 않는다', () => {
    const i = issue('1', { status: 'resolved' })
    Object.defineProperty(i, 'userCount', {
      get() {
        throw new Error('read')
      },
    })
    expect(() => build([i], {}, { '1': [] })).not.toThrow()
  })
})
