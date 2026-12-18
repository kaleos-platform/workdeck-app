/**
 * 분석 자동 스케줄러
 * 매 정시 분석 스케줄을 확인하고, 조건 충족 시 분석을 트리거한다.
 */

// ─── 타입 정의 ─────────────────────────────────────────────────────────────────

type AnalysisSchedule = {
  enabled: boolean
  intervalDays: number
  analysisHour: number | null
  triggerAfterCollection: boolean
  slackNotify: boolean
  lastAnalyzedAt: string | null
}

type ScheduleWithWorkspace = AnalysisSchedule & {
  workspaceId: string
}

// ─── API 헬퍼 ─────────────────────────────────────────────────────────────────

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

/** 워커 인증 헤더를 포함한 fetch 래퍼 */
async function workerFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const url = `${getBaseUrl()}${path}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-worker-api-key': getWorkerApiKey(),
    ...(options.headers as Record<string, string> | undefined),
  }

  return fetch(url, { ...options, headers })
}

// ─── 스케줄 체크 로직 ──────────────────────────────────────────────────────────

/** 전체 활성 분석 스케줄 조회 (워커 전용 엔드포인트) */
async function fetchActiveSchedules(): Promise<ScheduleWithWorkspace[]> {
  const response = await workerFetch('/api/analysis/schedule/active')

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`활성 스케줄 조회 실패 [${response.status}]: ${body}`)
  }

  const data = await response.json()
  return data.schedules
}

/** 분석이 필요한지 판단 */
function needsAnalysis(schedule: ScheduleWithWorkspace): boolean {
  if (!schedule.enabled) return false

  // 수집 후 자동 분석 모드면 스케줄러에서 무시 (수집 완료 시 트리거됨)
  if (schedule.triggerAfterCollection) return false

  const now = new Date()

  // 시각 설정이 있으면 해당 시각에만 실행 (KST 기준)
  if (schedule.analysisHour != null) {
    const kstHour = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Seoul' })).getHours()
    if (kstHour !== schedule.analysisHour) return false
  }

  // 한 번도 분석하지 않은 경우 → 즉시 실행
  if (!schedule.lastAnalyzedAt) return true

  return isAnalysisIntervalDue(schedule.lastAnalyzedAt, schedule.intervalDays, now)
}

const kstDayNumber = (d: Date) => Math.floor((d.getTime() + 9 * 3_600_000) / 86_400_000)

/**
 * intervalDays 경과 여부 — KST 날짜 단위로 비교한다.
 * 시각 단위로 비교하면 직전 분석이 09:10 에 끝나고 이번 체크가 09:05 일 때 6.99일로 미달돼 하루씩 밀린다.
 */
export function isAnalysisIntervalDue(
  lastAnalyzedAt: string | Date | null,
  intervalDays: number,
  now: Date = new Date()
): boolean {
  if (!lastAnalyzedAt) return true
  return kstDayNumber(now) - kstDayNumber(new Date(lastAnalyzedAt)) >= intervalDays
}

/** 분석 트리거 — 항상 최근 30일 범위로 종합 분석 */
async function triggerAnalysis(workspaceId: string, _intervalDays: number): Promise<string> {
  const now = new Date()
  const from = new Date(now)
  from.setDate(from.getDate() - 30)

  // 날짜 포맷: YYYY-MM-DD
  const formatDate = (d: Date) => d.toISOString().split('T')[0]

  const response = await workerFetch('/api/analysis/trigger', {
    method: 'POST',
    body: JSON.stringify({
      workspaceId,
      from: formatDate(from),
      to: formatDate(now),
      reportType: 'DAILY_REVIEW',
      triggeredBy: 'scheduled',
    }),
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`분석 트리거 실패 [${response.status}]: ${body}`)
  }

  const data = await response.json()
  return data.reportId
}

// ─── 메인 ──────────────────────────────────────────────────────────────────────

/**
 * 분석 스케줄 체크 및 실행
 * 활성 스케줄을 순회하며 조건 충족 시 분석을 트리거한다.
 */
export async function checkAndRunAnalysis(): Promise<void> {
  let schedules: ScheduleWithWorkspace[]

  try {
    schedules = await fetchActiveSchedules()
  } catch (error) {
    console.error('[analysis-scheduler] 스케줄 조회 실패:', error)
    return
  }

  console.log(`[analysis-scheduler] 활성 스케줄 ${schedules.length}개 조회됨`)

  for (const schedule of schedules) {
    if (!needsAnalysis(schedule)) {
      continue
    }

    console.log(
      `[analysis-scheduler] 분석 트리거: workspace=${schedule.workspaceId}, ` +
        `intervalDays=${schedule.intervalDays}, lastAnalyzedAt=${schedule.lastAnalyzedAt}`
    )

    try {
      const reportId = await triggerAnalysis(schedule.workspaceId, schedule.intervalDays)
      console.log(`[analysis-scheduler] 분석 시작됨: reportId=${reportId}`)

      // Slack 알림은 analysis-poller가 분석 완료 후 자동 발송
    } catch (error) {
      console.error(
        `[analysis-scheduler] 분석 트리거 실패: workspace=${schedule.workspaceId}`,
        error
      )
    }
  }
}
