/**
 * 분석 폴링 모듈
 * 30초마다 PENDING 상태의 분석 리포트를 확인하고 실행한다.
 * 코드가 계산한 판정 후보(deterministicSignals)를 그대로 제안으로 저장한다(LLM 호출 없음).
 * 완료 후 Slack 알림을 발송한다.
 */

import { notifyAnalysisDone, notifyAnalysisFailed } from './slack-notifier.js'

const POLL_INTERVAL = 30_000 // 30초
let isProcessing = false

function getBaseUrl(): string {
  const url = process.env.WORKDECK_API_URL
  if (!url) throw new Error('WORKDECK_API_URL 환경변수가 설정되지 않았습니다')
  return url.replace(/\/$/, '')
}

function getWorkerApiKey(): string {
  const key = process.env.WORKER_API_KEY
  if (!key) throw new Error('WORKER_API_KEY 환경변수가 설정되지 않았습니다')
  return key
}

async function workerFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const url = `${getBaseUrl()}${path}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-worker-api-key': getWorkerApiKey(),
    ...(options.headers as Record<string, string> | undefined),
  }
  return fetch(url, { ...options, headers })
}

export interface NegativeKeywordSummary {
  candidateCount: number
  campaignCount: number
  spendingAfterRemovalCount: number
}

/**
 * 제외 키워드 후보 요약 조회 — 알림 부가 정보라 실패·타임아웃·비 2xx 는 모두 undefined(로그만).
 * 테스트용으로 export.
 */
export async function fetchNegativeKeywordSummary(
  workspaceId: string | undefined
): Promise<NegativeKeywordSummary | undefined> {
  if (!workspaceId) return undefined
  try {
    const res = await workerFetch('/api/coupang-ads/negative-keyword-candidates', {
      headers: { 'x-workspace-id': workspaceId },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      console.warn(`[analysis-poller] 제외 키워드 요약 조회 실패 [${res.status}]`)
      return undefined
    }
    const body = (await res.json()) as {
      campaigns?: Array<{ candidates?: unknown[] }>
      spendingAfterRemoval?: unknown[]
    }
    const campaigns = body.campaigns ?? []
    return {
      candidateCount: campaigns.reduce((n, c) => n + (c.candidates?.length ?? 0), 0),
      campaignCount: campaigns.filter((c) => (c.candidates?.length ?? 0) > 0).length,
      spendingAfterRemovalCount: body.spendingAfterRemoval?.length ?? 0,
    }
  } catch (err) {
    console.warn('[analysis-poller] 제외 키워드 요약 조회 오류(무시):', err)
    return undefined
  }
}

// 같은 workspace·같은 종류 알림은 KST 하루 1회. analysisHour 미지정이면 실패 후 매 정시 재시도되기 때문.
// ponytail: 메모리 Map 이라 워커 재시작 시 초기화 — 재시작은 드물어 허용, 필요해지면 서버 측 기록으로.
const lastFailureAlert = new Map<string, string>()

/** 분석 실패/주의 알림 — 하루 1회 억제, 발송 실패는 로그만. 테스트용으로 export. */
export async function alertAnalysisProblem(params: {
  error: string
  workspaceId?: string
}): Promise<void> {
  const key = `${params.workspaceId ?? '-'}:failed`
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' })
  if (lastFailureAlert.get(key) === today) {
    console.log(`[analysis-poller] 같은 실패 알림 오늘 이미 발송 — 생략`)
    return
  }
  try {
    const sent = await notifyAnalysisFailed(params)
    if (sent) lastFailureAlert.set(key, today)
    else console.error('[analysis-poller] 분석 실패 알림 미발송(채널·토글·대상 조회 확인 필요)')
  } catch (err) {
    console.error('[analysis-poller] 분석 실패 알림 발송 에러:', err)
  }
}

type Priority = 'HIGH' | 'MEDIUM' | 'LOW'

export interface AnalysisSuggestion {
  type: string
  priority: Priority
  campaignId: string
  target: string
  reason: string
  appliedRule: string
  currentValue?: number
}

const PRIORITY_ORDER: Record<Priority, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }
// 알 수 없는 priority 는 맨 뒤
const rank = (p: string) => PRIORITY_ORDER[p as Priority] ?? 3

/** 코드가 산출한 판정 후보를 제안으로 옮긴다. 이미 제거된 키워드는 뺀다. 테스트용으로 export. */
export function buildSuggestions(ctx: {
  deterministicSignals?: Array<Record<string, unknown>>
  removedKeywords?: Array<{ campaignId: string; keyword: string }>
}): AnalysisSuggestion[] {
  const removed = new Set(
    (ctx.removedKeywords ?? []).map((k) => `${k.campaignId}\u0000${k.keyword}`)
  )
  return (ctx.deterministicSignals ?? [])
    .filter((s) => s.type !== 'REMOVE_KEYWORD' || !removed.has(`${s.campaignId}\u0000${s.target}`))
    .map((s) => ({
      type: String(s.type),
      priority: s.priority as Priority,
      campaignId: String(s.campaignId),
      target: String(s.target),
      reason: String(s.reason),
      appliedRule: String(s.appliedRule),
      ...(s.currentValue != null ? { currentValue: Number(s.currentValue) } : {}),
    }))
    .sort((a, b) => rank(a.priority) - rank(b.priority))
}

const MAX_STORED_KEYWORD_SUGGESTIONS = 50

/** 저장할 리포트(요약·제안·metadata) 구성 — LLM 없이 컨텍스트만으로 만든다. 테스트용으로 export. */
export function buildReportPayload(ctx: Record<string, unknown>) {
  const all = buildSuggestions(ctx)
  // 제외 키워드 후보는 광고비 상위 N건만 저장(전체는 제외 키워드 화면). 캠페인 제안은 전부 유지.
  const keywordAll = all.filter((s) => s.type === 'REMOVE_KEYWORD')
  const keep = new Set(
    [...keywordAll]
      .sort((a, b) => (b.currentValue ?? 0) - (a.currentValue ?? 0))
      .slice(0, MAX_STORED_KEYWORD_SUGGESTIONS)
  )
  const suggestions = all.filter((s) => s.type !== 'REMOVE_KEYWORD' || keep.has(s))
  const campaigns = (ctx.campaigns as Array<Record<string, unknown>>) ?? []
  const inefficientKeywords = (ctx.inefficientKeywords as Array<unknown>) ?? []
  const activeRules = (ctx.activeRules as Array<{ id: string }>) ?? []
  const keywordCandidateCount = keywordAll.length
  const campaignSuggestionCount = all.length - keywordCandidateCount
  // campaignTargets 는 effectiveDate desc — 가장 최근의 non-null targetRoas 가 현재 목표
  const targets = (ctx.campaignTargets as Array<{ campaignId: string; targetRoas: unknown }>) ?? []
  const latestTarget = new Map<string, unknown>()
  for (const t of targets)
    if (t.targetRoas != null && !latestTarget.has(t.campaignId))
      latestTarget.set(t.campaignId, t.targetRoas)
  const noTargetCount = campaigns.filter(
    (c) => latestTarget.get(c.campaignId as string) == null
  ).length
  return {
    summary: `${campaigns.length}개 캠페인 분석. 캠페인 제안 ${campaignSuggestionCount}건 · 제외 키워드 후보 ${keywordCandidateCount}건 · 목표 미설정 캠페인 ${noTargetCount}개`,
    suggestions,
    metadata: {
      campaignCount: campaigns.length,
      inefficientKeywordCount: inefficientKeywords.length,
      engine: 'deterministic' as const,
      improvementSuggestions: [] as unknown[],
      rulesApplied: false,
      activeRuleCount: activeRules.length,
      keywordCandidatesTruncated: keywordAll.length > keep.size,
    },
  }
}

/**
 * 분석 완료 Slack 알림 발송 — 분석 파이프라인에서 분리된 부수효과.
 * @param enabled complete 응답의 slackNotify 게이트. false면 발송 스킵.
 * 발송 실패는 로그만 남기고 삼켜 분석 결과에 영향을 주지 않는다.
 */
async function maybeNotifyAnalysisDone(
  enabled: boolean,
  params: {
    summary: string
    suggestionCount: number
    campaignCount: number
    workspaceId?: string
    activeRuleCount?: number
    topSuggestions?: Array<{ type: string; priority: string; target: string; reason: string }>
    negativeKeywordSummary?: NegativeKeywordSummary
  }
): Promise<void> {
  if (!enabled) {
    console.log('[analysis-poller] slackNotify=false — 분석 완료 알림 스킵')
    return
  }
  try {
    await notifyAnalysisDone(params)
  } catch (err) {
    console.error('[analysis-poller] 분석 완료 알림 발송 실패(무시):', err)
  }
}

/** 분석 최종 실패 — FAILED 저장과 Slack 알림을 서로 독립적으로 시도한다. 테스트용으로 export. */
export async function handleAnalysisFailure(
  reportId: string,
  workspaceId: string | undefined,
  err: unknown
): Promise<void> {
  const error = err instanceof Error ? err.message : '알 수 없는 오류'
  try {
    const res = await workerFetch(`/api/analysis/reports/${reportId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ status: 'FAILED', summary: '', error }),
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      console.error(`[analysis-poller] FAILED 저장 실패 [${res.status}]: ${body.slice(0, 200)}`)
    }
  } catch (saveErr) {
    console.error('[analysis-poller] FAILED 저장 요청 에러:', saveErr)
  }
  await alertAnalysisProblem({ error, workspaceId })
}

export function startAnalysisPoller(): void {
  setInterval(async () => {
    if (isProcessing) return

    try {
      // 1. PENDING 분석 조회
      const pendingRes = await workerFetch('/api/analysis/reports/pending')
      if (!pendingRes.ok) return
      const pendingData = await pendingRes.json()
      if (!pendingData.report) return

      const reportId = pendingData.report.id as string
      const workspaceId = pendingData.report.workspaceId as string | undefined
      console.log(`\n[analysis-poller] PENDING 분석 발견: ${reportId}`)
      isProcessing = true

      try {
        // 2. 컨텍스트 빌드 (API — Vercel에서 DB 쿼리만, 빠름)
        const runRes = await workerFetch(`/api/analysis/reports/${reportId}/run`, {
          method: 'POST',
        })
        if (!runRes.ok) {
          const body = await runRes.text().catch(() => '')
          console.error(
            `[analysis-poller] 컨텍스트 빌드 실패 [${runRes.status}]: ${body.slice(0, 200)}`
          )
          // 404 = claim 실패(다른 워커가 이미 가져감) — 알리지 않는다.
          // 그 밖(빌드 실패 500·게이트웨이 타임아웃 등)은 claim 뒤라 PROCESSING 에 묶일 수 있어 FAILED 저장+알림.
          // 서버가 이미 FAILED 로 저장했으면 /complete 는 404 로 끝나 무해하다.
          if (runRes.status !== 404) {
            await handleAnalysisFailure(
              reportId,
              workspaceId,
              new Error(`컨텍스트 빌드 실패 [${runRes.status}]: ${body.slice(0, 200)}`)
            )
          }
          return
        }

        const { context } = (await runRes.json()) as { context: Record<string, unknown> }

        // 3. 코드가 계산한 판정 후보를 제안으로 변환 (LLM 호출 없음)
        const { summary, suggestions, metadata } = buildReportPayload(context)
        console.log(`[analysis-poller] 분석 완료: ${suggestions.length}개 제안 (deterministic)`)
        const activeRuleCount = metadata.activeRuleCount
        const campaignCount = metadata.campaignCount

        // 4. 결과 저장 (API — 빠름)
        const completeRes = await workerFetch(`/api/analysis/reports/${reportId}/complete`, {
          method: 'POST',
          body: JSON.stringify({
            status: 'COMPLETED',
            summary,
            suggestions,
            metadata,
          }),
        })

        if (completeRes.ok) {
          console.log(`[analysis-poller] 분석 완료 저장: ${reportId}`)

          // 5. Slack 알림 발송 — 분석/저장과 분리된 부수효과.
          //    발송 여부는 complete 응답의 slackNotify 게이트를 따르며, 발송 실패가 분석 결과에 영향 없도록 격리.
          const completeBody = (await completeRes.json().catch(() => ({}))) as {
            slackNotify?: boolean
          }
          const slackNotify = completeBody.slackNotify !== false
          const negativeKeywordSummary = slackNotify
            ? await fetchNegativeKeywordSummary(workspaceId)
            : undefined
          await maybeNotifyAnalysisDone(slackNotify, {
            negativeKeywordSummary,
            summary,
            suggestionCount: suggestions.length,
            campaignCount,
            workspaceId,
            activeRuleCount,
            topSuggestions: suggestions.map((s) => ({
              type: s.type,
              priority: s.priority,
              target: s.target,
              reason: s.reason,
            })),
          })
        } else {
          const body = await completeRes.text().catch(() => '')
          console.error(
            `[analysis-poller] 결과 저장 실패 [${completeRes.status}]: ${body.slice(0, 200)}`
          )
          // 404 = 분석 중 사용자가 취소해 이미 PROCESSING 이 아님 — 알리지 않는다.
          if (completeRes.status !== 404) {
            await alertAnalysisProblem({
              error: `분석은 끝났지만 결과 저장 실패 [${completeRes.status}]: ${body.slice(0, 150)}`,
              workspaceId,
            })
          }
        }
      } catch (err) {
        console.error(`[analysis-poller] 분석 실행 에러: ${reportId}`, err)

        await handleAnalysisFailure(reportId, workspaceId, err)
      } finally {
        isProcessing = false
      }
    } catch {
      // API 서버 미실행 등 — 조용히 무시
    }
  }, POLL_INTERVAL)

  console.log(`분석 폴링 시작 (${POLL_INTERVAL / 1000}초 간격)`)
}
