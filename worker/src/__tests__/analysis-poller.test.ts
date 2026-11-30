/** @jest-environment node */
import {
  alertAnalysisProblem,
  buildSuggestions,
  handleAnalysisFailure,
  fetchNegativeKeywordSummary,
} from '../analysis-poller.js'
import { notifyAnalysisFailed } from '../slack-notifier.js'

jest.mock('../slack-notifier.js')
const notify = notifyAnalysisFailed as jest.MockedFunction<typeof notifyAnalysisFailed>

let calls: string[]

function mockFetch(completeStatus = 200) {
  global.fetch = jest.fn(async () => {
    calls.push('complete')
    return completeStatus === 200
      ? Response.json({ status: 'FAILED' })
      : new Response('{"error":"x"}', { status: completeStatus })
  }) as typeof fetch
}

beforeEach(() => {
  process.env.WORKDECK_API_URL = 'http://app.test'
  process.env.WORKER_API_KEY = 'worker-key'
  calls = []
  notify.mockReset()
  notify.mockResolvedValue(true)
})

const signal = (over: Record<string, unknown>) => ({
  type: 'ADJUST_BUDGET',
  priority: 'MEDIUM',
  campaignId: 'c1',
  campaignName: 'camp',
  target: 'camp',
  metric: 'roas',
  currentValue: 80,
  thresholdValue: 100,
  appliedRule: '목표 ROAS',
  reason: '근거',
  ...over,
})

describe('buildSuggestions', () => {
  test('신호를 type·priority·campaignId·target·reason·appliedRule·currentValue 로 그대로 옮긴다', () => {
    const out = buildSuggestions({ deterministicSignals: [signal({})] })
    expect(out).toEqual([
      {
        type: 'ADJUST_BUDGET',
        priority: 'MEDIUM',
        campaignId: 'c1',
        target: 'camp',
        reason: '근거',
        appliedRule: '목표 ROAS',
        currentValue: 80,
      },
    ])
  })

  test('currentValue 가 null 이면 키를 생략한다', () => {
    const [s] = buildSuggestions({ deterministicSignals: [signal({ currentValue: null })] })
    expect(s).not.toHaveProperty('currentValue')
  })

  test('이미 제거된 키워드(campaignId+keyword)는 제외하고 다른 캠페인의 같은 키워드는 남긴다', () => {
    const out = buildSuggestions({
      deterministicSignals: [
        signal({ type: 'REMOVE_KEYWORD', campaignId: 'c1', target: 'kw' }),
        signal({ type: 'REMOVE_KEYWORD', campaignId: 'c2', target: 'kw' }),
        signal({ type: 'REMOVE_KEYWORD', campaignId: 'c1', target: 'kw2' }),
      ],
      removedKeywords: [{ campaignId: 'c1', keyword: 'kw' }],
    })
    expect(out.map((s) => `${s.campaignId}:${s.target}`)).toEqual(['c2:kw', 'c1:kw2'])
  })

  test('HIGH → MEDIUM → LOW 순으로 안정 정렬한다', () => {
    const out = buildSuggestions({
      deterministicSignals: [
        signal({ priority: 'LOW', target: 'a' }),
        signal({ priority: 'HIGH', target: 'b' }),
        signal({ priority: 'MEDIUM', target: 'c' }),
        signal({ priority: 'HIGH', target: 'd' }),
      ],
    })
    expect(out.map((s) => s.target)).toEqual(['b', 'd', 'c', 'a'])
  })

  test('신호가 없으면 빈 배열', () => {
    expect(buildSuggestions({})).toEqual([])
  })
})

test('최종 실패 → FAILED 저장 + 실패 알림, 같은 날 두 번째는 억제', async () => {
  mockFetch()
  const err = new Error('컨텍스트 빌드 실패 [500]')
  await handleAnalysisFailure('r1', 'ws-fail', err)
  expect(calls).toEqual(['complete'])
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceId: 'ws-fail', error: '컨텍스트 빌드 실패 [500]' })
  )

  await handleAnalysisFailure('r2', 'ws-fail', err)
  expect(calls).toEqual(['complete', 'complete']) // 저장은 매번
  expect(notify).toHaveBeenCalledTimes(1) // 알림은 하루 1회
})

test('FAILED 저장이 실패해도 알림은 보낸다', async () => {
  mockFetch(500)
  await handleAnalysisFailure('r3', 'ws-save-fail', new Error('down'))
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-save-fail' }))
})

test('알림 미발송(false)이면 억제 기록을 남기지 않아 다음에 다시 시도', async () => {
  notify.mockResolvedValueOnce(false)
  await alertAnalysisProblem({ error: 'x', workspaceId: 'ws-retry' })
  await alertAnalysisProblem({ error: 'x', workspaceId: 'ws-retry' })
  expect(notify).toHaveBeenCalledTimes(2)
})

describe('fetchNegativeKeywordSummary', () => {
  test('성공: 후보·캠페인·제거 후 지출 개수 집계 + workspace 헤더', async () => {
    const fn = jest.fn(async () =>
      Response.json({
        campaigns: [{ candidates: [{}, {}] }, { candidates: [] }, { candidates: [{}] }],
        spendingAfterRemoval: [{}, {}],
      })
    )
    global.fetch = fn as unknown as typeof fetch
    await expect(fetchNegativeKeywordSummary('ws1')).resolves.toEqual({
      candidateCount: 3,
      campaignCount: 2,
      spendingAfterRemovalCount: 2,
    })
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://app.test/api/coupang-ads/negative-keyword-candidates')
    expect((init.headers as Record<string, string>)['x-workspace-id']).toBe('ws1')
  })

  test('404 는 undefined', async () => {
    global.fetch = jest.fn(async () => new Response('nf', { status: 404 })) as typeof fetch
    await expect(fetchNegativeKeywordSummary('ws1')).resolves.toBeUndefined()
  })

  test('타임아웃(abort)은 undefined', async () => {
    global.fetch = jest.fn(async () => {
      throw new DOMException('timeout', 'TimeoutError')
    }) as typeof fetch
    await expect(fetchNegativeKeywordSummary('ws1')).resolves.toBeUndefined()
  })

  test('workspaceId 없으면 호출 안 함', async () => {
    const fn = jest.fn()
    global.fetch = fn as unknown as typeof fetch
    await expect(fetchNegativeKeywordSummary(undefined)).resolves.toBeUndefined()
    expect(fn).not.toHaveBeenCalled()
  })
})
