/**
 * @jest-environment node
 */
import type { ErrorRow } from '@/components/admin/errors-table'

const buildErrorRows = jest.fn()
const sendSystemNotification = jest.fn()
const isSentryApiConfigured = jest.fn()

jest.mock('@/lib/sentry/error-rows', () => ({
  buildErrorRows: (...a: unknown[]) => buildErrorRows(...a),
}))
jest.mock('server-only', () => ({}))
jest.mock('@/lib/sentry/api', () => ({ isSentryApiConfigured: () => isSentryApiConfigured() }))
jest.mock('@/lib/slack/send-notification', () => ({
  OPS_SPACE_ID: 'ops',
  sendSystemNotification: (...a: unknown[]) => sendSystemNotification(...a),
}))

import { buildDigestMessage, runSentryAutofixDigest } from '../autofix-digest'

const ID = '20261125-043000-ab12-WEB-1A'
const SHA = '0123456789abcdef'
const base = {
  id: '99',
  shortId: 'WEB-1A',
  title: 't',
  culprit: '',
  permalink: '',
  count: 5,
  userCount: 2,
  firstSeen: new Date().toISOString(),
} as unknown as ErrorRow

const approval = (over: Partial<ErrorRow> = {}): ErrorRow => ({
  ...base,
  stage: 'approval',
  triage: { p: 'P1', cat: 'data-loss', act: 'fix', at: '' },
  autofix: {
    kind: 'ready',
    id: ID,
    sha: SHA,
    files: 2,
    lines: 35,
    verify: 'ok',
    review: 'approve',
  },
  ...over,
})
const confirm = (over: Partial<ErrorRow> = {}): ErrorRow => ({
  ...base,
  id: '100',
  stage: 'confirm',
  triage: { p: 'P2', cat: 'degraded', act: 'confirm', at: '' },
  autofix: { kind: 'none' },
  ...over,
})

describe('buildDigestMessage', () => {
  it('보고할 것이 없으면 null', () => {
    expect(
      buildDigestMessage([{ ...base, stage: 'unjudged', triage: null, autofix: { kind: 'none' } }])
    ).toBeNull()
  })

  it('승인 대기 행: 헤더·본문·버튼 value 형식', () => {
    const msg = buildDigestMessage([approval(), confirm()])!
    expect(msg.text).toBe('Sentry 오류 판단 — P1 1 · P2 1 · P3 0 · 판단 전 0')
    const json = JSON.stringify(msg.blocks)
    expect(json).toContain('*승인 대기* WEB-1A')
    expect(json).toContain('변경 2개 파일/35줄 · 검증 통과 · 리뷰 approve')
    expect(json).toContain('*확인 필요*')
    const buttons = (msg.blocks as { type: string; elements?: Record<string, unknown>[] }[]).find(
      (b) => b.type === 'actions'
    )!.elements!
    expect(buttons[0]).toMatchObject({
      style: 'primary',
      action_id: 'sentry_autofix_approve',
      value: `99|${ID}|${SHA}`,
    })
    expect(buttons[1]).toMatchObject({
      action_id: 'sentry_autofix_open',
      url: 'https://admin.workdeck.work/admin/errors?stage=approval',
    })
  })

  it('확인 필요 줄마다 분석 요청 버튼(value=issueId)', () => {
    const msg = buildDigestMessage([confirm(), confirm({ id: '101', shortId: 'WEB-2B' })])!
    const acts = (msg.blocks as { type: string; elements?: Record<string, unknown>[] }[]).filter(
      (b) => b.type === 'actions'
    )
    expect(acts.map((a) => a.elements![0])).toEqual([
      expect.objectContaining({
        text: { type: 'plain_text', text: '분석 요청' },
        action_id: 'sentry_autofix_analyze',
        value: '100',
      }),
      expect.objectContaining({ action_id: 'sentry_autofix_analyze', value: '101' }),
    ])
  })

  it('검증 실패 ready(확인 필요로 표시)에는 분석 버튼이 없다', () => {
    const bad = approval({
      autofix: {
        kind: 'ready',
        id: ID,
        sha: SHA,
        files: 1,
        lines: 1,
        verify: 'fail',
        review: 'approve',
      },
    })
    expect(JSON.stringify(buildDigestMessage([bad])!.blocks)).not.toContain(
      'sentry_autofix_analyze'
    )
  })

  it('Sentry 제목은 이스케이프·절단된다', () => {
    const msg = buildDigestMessage([
      approval({ title: '<@U123> *bold* <https://x|y> ' + 'a'.repeat(200), shortId: '<!channel>' }),
    ])!
    const json = JSON.stringify(msg.blocks)
    expect(json).not.toContain('<@U123>')
    expect(json).not.toContain('<https://x|y>')
    expect(json).not.toContain('<!channel>')
    expect(json).toContain('&lt;@U123&gt;')
    expect(json).not.toContain('a'.repeat(100))
  })

  it('검증 실패 ready 는 버튼 없이 확인 필요로', () => {
    const bad = approval({
      autofix: {
        kind: 'ready',
        id: ID,
        sha: SHA,
        files: 1,
        lines: 1,
        verify: 'fail',
        review: 'approve',
      },
    })
    const msg = buildDigestMessage([bad])!
    const json = JSON.stringify(msg.blocks)
    expect(json).not.toContain('sentry_autofix_approve')
    expect(json).not.toContain('승인 대기*')
    expect(json).toContain('*확인 필요* WEB-1A')
  })

  it('제목의 URL 은 자동 링크되지 않는다', () => {
    const json = JSON.stringify(
      buildDigestMessage([approval({ title: 'see https://evil.example/x' })])!.blocks
    )
    expect(json).not.toContain('https://evil')
    expect(json).toContain('https:\u2044\u2044evil.example')
  })

  it('승인 대기·확인 필요는 각각 최대 5건', () => {
    const rows = [
      ...Array.from({ length: 7 }, (_, i) => approval({ id: String(i), shortId: `A${i}` })),
      ...Array.from({ length: 7 }, (_, i) => confirm({ id: `c${i}`, shortId: `C${i}` })),
    ]
    const json = JSON.stringify(buildDigestMessage(rows)!.blocks)
    expect(json.match(/승인 대기\*/g)).toHaveLength(5)
    expect(json.match(/확인 필요\*/g)).toHaveLength(5)
    expect(json.match(/sentry_autofix_analyze/g)).toHaveLength(5)
  })
})

describe('runSentryAutofixDigest', () => {
  beforeEach(() => jest.clearAllMocks())

  it('Sentry 미설정이면 skipped', async () => {
    isSentryApiConfigured.mockReturnValue(false)
    expect(await runSentryAutofixDigest()).toEqual({ skipped: true })
    expect(buildErrorRows).not.toHaveBeenCalled()
  })

  it('보낼 것이 없으면 발송 없이 skipped', async () => {
    isSentryApiConfigured.mockReturnValue(true)
    buildErrorRows.mockResolvedValue({ rows: [] })
    expect(await runSentryAutofixDigest()).toEqual({ skipped: true })
    expect(sendSystemNotification).not.toHaveBeenCalled()
  })

  it('운영 Space 로 발송하고 결과를 반환', async () => {
    isSentryApiConfigured.mockReturnValue(true)
    buildErrorRows.mockResolvedValue({ rows: [approval()] })
    sendSystemNotification.mockResolvedValue(true)
    expect(await runSentryAutofixDigest()).toEqual({ sent: true })
    expect(sendSystemNotification).toHaveBeenCalledWith(expect.objectContaining({ spaceId: 'ops' }))
  })
})

describe('긴급 줄', () => {
  const urgentRow = { ...approval(), shortId: 'WEB-9', urgent: { active: true } } as ErrorRow
  it('긴급 1건이면 헤더 다음 줄에 포함', () => {
    const m = buildDigestMessage([urgentRow])!
    expect(JSON.stringify(m.blocks)).toContain('긴급 1건')
    expect(JSON.stringify(m.blocks)).toContain('WEB-9')
  })
  it('긴급 행만 있어도 요약을 보낸다', () => {
    const only = { ...urgentRow, stage: 'unjudged', triage: null } as ErrorRow
    const m = buildDigestMessage([only])
    expect(JSON.stringify(m?.blocks)).toContain('긴급 1건')
  })
  it('0건이면 미포함', () => {
    expect(JSON.stringify(buildDigestMessage([approval()])!.blocks)).not.toContain('긴급')
  })
})
