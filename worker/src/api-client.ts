/**
 * Workdeck API 클라이언트
 * 워커에서 메인 Next.js 앱 API를 호출하기 위한 래퍼
 */
import type { ApiOptionIdentity } from './coupang-api/product-map.js'
import type { NaverCommerceStoreSecret } from './naver-commerce.js'

// ─── 타입 정의 ─────────────────────────────────────────────────────────────────

/** CollectionRun 상태 */
export type CollectionStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'DOWNLOADING'
  | 'PARSING'
  | 'COMPLETED'
  | 'FAILED'

/** CollectionRun 데이터 */
export type CollectionRun = {
  id: string
  workspaceId: string
  status: CollectionStatus
  triggeredBy: string
  error: string | null
  uploadId: string | null
  startedAt: string | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
}

/** Run 업데이트 요청 */
export type UpdateRunData = {
  status?: CollectionStatus
  error?: string | null
  uploadId?: string | null
  /** API 연결 테스트(probe) 결과 — probeApi=true 인 run 에서만 채운다. */
  probeResult?: ProbeResult
}

/**
 * POST /api/collection/runs {probeApi:true} → runApiProbe() 결과.
 * UI 가 이미 이 모양으로 구현돼 있어 필드명을 그대로 맞춘다(team-lead 확정 계약).
 */
export type ProbeResult = {
  ok: boolean
  /** 쿠팡이 IP allowlist 미등록으로 거부한 경우 true */
  ipBlocked?: boolean
  /** 워커 공인 IP (https://api.ipify.org 조회값) — 실패 케이스에도 채운다(Wing 등록 안내용) */
  publicIp?: string
  /** 사용자에게 보여줄 한국어 한 줄 안내 */
  message?: string
}

/** 자격증명 응답 */
export type CredentialResponse = {
  workspaceId: string
  loginId: string
  encryptedPassword: string
  passwordIv: string
  /** 쿠팡 판매분석(VENDOR) 수집 여부 — false면 inventory_health만 수집 */
  collectVendorSales?: boolean
}

// ─── API 클라이언트 ──────────────────────────────────────────────────────────────

function getBaseUrl(): string {
  const url = process.env.WORKDECK_API_URL
  if (!url) throw new Error('WORKDECK_API_URL 환경변수가 설정되지 않았습니다')
  return url.replace(/\/$/, '') // trailing slash 제거
}

function getWorkerApiKey(): string {
  const key = process.env.WORKER_API_KEY
  if (!key) throw new Error('WORKER_API_KEY 환경변수가 설정되지 않았습니다')
  return key
}

/** 앱 API 가 2xx 가 아니다 — 상태 코드로 분기할 수 있게 status 를 싣는다(메시지는 기존과 같다). */
export class WorkerApiError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'WorkerApiError'
  }
}

/** 워커 인증 헤더를 포함한 fetch 래퍼 */
async function workerFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const url = `${getBaseUrl()}${path}`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-worker-api-key': getWorkerApiKey(),
    ...(options.headers as Record<string, string> | undefined),
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(60_000), ...options, headers })

  if (!response.ok) {
    const body = await response.text()
    throw new WorkerApiError(
      response.status,
      `API 요청 실패 [${response.status}]: ${path} — ${body}`
    )
  }

  return response
}

// ─── 공개 메서드 ─────────────────────────────────────────────────────────────────

/**
 * 새 수집 실행(CollectionRun) 생성
 * POST /api/collection/runs
 */
export async function createCollectionRun(triggeredBy: string): Promise<CollectionRun> {
  const response = await workerFetch('/api/collection/runs', {
    method: 'POST',
    body: JSON.stringify({ triggeredBy }),
  })
  const data = await response.json()
  return data.run
}

/**
 * 수집 실행 상태 업데이트
 * PATCH /api/collection/runs/[runId]
 */
export async function updateCollectionRun(
  runId: string,
  data: UpdateRunData
): Promise<CollectionRun> {
  const response = await workerFetch(`/api/collection/runs/${runId}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  })
  const result = await response.json()
  return result.run
}

/**
 * 암호화된 자격증명 조회 (셋업 전용)
 * GET /api/collection/credentials
 */
export async function getCredentials(): Promise<CredentialResponse> {
  const response = await workerFetch('/api/collection/credentials')
  const data = await response.json()
  return data.credential
}

/**
 * 미처리 수동 수집 조회 (Worker 폴링용)
 * GET /api/collection/runs/pending
 * @returns 가장 오래된 PENDING 레코드 1건 또는 null
 */
export async function getPendingRun(): Promise<{
  id: string
  workspaceId: string
  collectAds: boolean
  collectInventory: boolean
  /** true면 [연결 테스트] 트리거 — 전체 수집이 아니라 runApiProbe() 로 분기해야 한다. */
  probeApi: boolean
} | null> {
  const response = await workerFetch('/api/collection/runs/pending')
  const data = await response.json()
  if (!data.run) return null
  return {
    id: data.run.id,
    workspaceId: data.run.workspaceId,
    // 앱이 필드를 안 보내는 구버전 호환: 미정의는 전체 수집(true)로 폴백.
    collectAds: data.run.collectAds ?? true,
    collectInventory: data.run.collectInventory ?? true,
    probeApi: data.run.probeApi ?? false,
  }
}

/**
 * 쿠팡 API 자격증명 조회 (워커 전용)
 * GET /api/collection/api-credentials
 */
export type ApiCredentialResponse = {
  vendorId: string
  accessKey: string
  secretKey: string // 암호문 (v1 GCM 또는 v0 CBC hex)
  encryptionIv: string
  isActive: boolean
} | null

export async function getApiCredential(): Promise<ApiCredentialResponse> {
  const response = await workerFetch('/api/collection/api-credentials')
  const data = await response.json()
  return data.credential ?? null
}

/**
 * 데이터 종류별 수집 소스 설정 조회 (워커 전용)
 * GET /api/collection/source-setting
 */
export type SourceSettingResponse = {
  inventorySource: 'CRAWL' | 'API'
  salesSource: 'CRAWL' | 'API'
  settlementSource: 'CRAWL' | 'API'
  productSource: 'CRAWL' | 'API'
}

export async function getSourceSetting(): Promise<SourceSettingResponse> {
  const response = await workerFetch('/api/collection/source-setting')
  // 라우트는 { setting } 래퍼로 응답한다. 본문을 그대로 반환하면 inventorySource 가
  // undefined 가 되어 타입 에러 없이 조용히 CRAWL 분기로 떨어진다 — 소스를 API 로
  // 전환해도 크롤링이 계속 도는 무음 실패가 된다(실제로 겪음).
  const data = await response.json()
  return (data?.setting ?? data) as SourceSettingResponse
}

/**
 * 최신 크롤링(INVENTORY_HEALTH) 스냅샷 요약 조회 — Phase 0 대조 스크립트용 (워커 전용)
 * GET /api/collection/api-verify-baseline
 */
export type ApiVerifyBaseline = {
  snapshotDate: string | null
  rowCount: number
  optionIdCount: number
  skuIdCount: number
  totalOrderableQuantity: number
  skuIds: string[]
} | null

export async function getApiVerifyBaseline(): Promise<ApiVerifyBaseline> {
  const response = await workerFetch('/api/collection/api-verify-baseline')
  // { baseline } 래퍼 — 스냅샷이 없으면 baseline: null 이 온다.
  const data = await response.json()
  return (data?.baseline ?? null) as ApiVerifyBaseline
}

/**
 * probe run 결과 기록 — PATCH /api/collection/runs/[runId] { probeResult } 의 얇은 래퍼.
 * runApiProbe() 가 상태(COMPLETED/FAILED)와 probeResult 를 한 번에 넣을 때 사용.
 */
export async function reportProbeResult(
  runId: string,
  status: CollectionStatus,
  probeResult: ProbeResult
): Promise<CollectionRun> {
  return updateCollectionRun(runId, { status, probeResult })
}

/**
 * 리포트 파일 업로드 (multipart/form-data)
 * POST /api/collection/upload
 */
export async function uploadReport(
  buffer: Buffer,
  fileName: string,
  workspaceId?: string
): Promise<{
  uploadId: string
  inserted: number
  skipped: number
  totalRows: number
  insertedRows: number
  duplicateRows: number
  periodStart?: string
  periodEnd?: string
}> {
  const formData = new FormData()
  formData.append('file', new Blob([new Uint8Array(buffer)]), fileName)
  if (workspaceId) {
    formData.append('workspaceId', workspaceId)
  }

  const url = `${getBaseUrl()}/api/collection/upload`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'x-worker-api-key': getWorkerApiKey(),
      // Content-Type은 FormData가 자동 설정 (boundary 포함)
    },
    body: formData,
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`API 요청 실패 [${response.status}]: /api/collection/upload — ${body}`)
  }

  return response.json()
}

/** Slack 알림 발송 대상 (멀티테넌트 — Space에 등록된 notifications 채널) */
export type SlackNotificationTargetResponse = {
  spaceId: string
  channelId: string
  botToken: string // 암호문 (v1 GCM 또는 v0 CBC) — 워커가 slack-token 용도 키로 복호화
  botTokenIv: string
} | null

/** Slack 알림 조회 결과 — target(발송 채널) + notifyEnabled(Deck 토글) */
export type SlackNotificationLookup = {
  target: SlackNotificationTargetResponse
  notifyEnabled: boolean
}

/**
 * workspaceId로 Slack 알림 발송 대상 + Deck 토글 상태 조회.
 * target이 null이면 notifications 채널 미등록(레거시 env 경로로 폴백).
 * deckKey를 넘기면 해당 Deck의 slackNotifyEnabled를 반환한다 — false면 호출자가 레거시 포함 전부 skip.
 * eventKey까지 넘기면 이벤트 단위 토글도 반영된다(togglable 이벤트가 off면 false).
 * deckKey 미지정이면 notifyEnabled는 항상 true(토글 무관).
 * GET /api/slack/notification-target?workspaceId=...&deckKey=...&eventKey=...
 */
export async function getSlackNotificationTarget(
  workspaceId: string,
  deckKey?: string,
  eventKey?: string
): Promise<SlackNotificationLookup> {
  const params = new URLSearchParams({ workspaceId })
  if (deckKey) params.set('deckKey', deckKey)
  if (eventKey) params.set('eventKey', eventKey)
  const response = await workerFetch(`/api/slack/notification-target?${params.toString()}`)
  const data = await response.json()
  return { target: data.target ?? null, notifyEnabled: data.notifyEnabled !== false }
}

/**
 * 재고 엑셀 파일 업로드 (multipart/form-data)
 * POST /api/inventory/upload-worker
 */
export async function uploadInventory(
  buffer: Buffer,
  fileName: string,
  workspaceId: string,
  snapshotDate?: string
): Promise<{
  success: boolean
  fileType: string
  totalRows: number
  insertedRows: number
  error?: string
}> {
  const formData = new FormData()
  formData.append('file', new Blob([new Uint8Array(buffer)]), fileName)
  formData.append('workspaceId', workspaceId)
  if (snapshotDate) {
    formData.append('snapshotDate', snapshotDate)
  }

  const url = `${getBaseUrl()}/api/inventory/upload-worker`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'x-worker-api-key': getWorkerApiKey(),
    },
    body: formData,
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`API 요청 실패 [${response.status}]: /api/inventory/upload-worker — ${body}`)
  }

  return response.json()
}

/** 쿠팡 상품 API 수집 결과 적재 — Task 4 extractProductItems() 출력을 그대로 넘긴다.
 * POST /api/coupang/product-items */
export async function upsertProductItems(
  spaceId: string,
  rows: unknown[]
): Promise<{ upserted: number }> {
  const response = await workerFetch('/api/coupang/product-items', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spaceId, rows }),
  })
  const data = await response.json()
  return { upserted: Number(data?.upserted ?? 0) }
}

/** 쿠팡 쓰기 잡(CoupangWriteJob) — 워커가 claim 한 잡 1건. */
export type CoupangWriteJobPayload = {
  id: string
  workspaceId: string
  spaceId: string
  kind: 'PRICE_CHANGE' | 'PRODUCT_SYNC'
  payload: unknown
}

/**
 * PENDING 쓰기 잡 1건 claim (경합 방지는 라우트의 updateMany 게이트가 담당).
 * POST /api/coupang/write-jobs/claim
 * `{ job }` 래퍼를 벗겨서 반환한다 — getSourceSetting() 과 같은 실수를 반복하지 않기 위해.
 */
export async function claimWriteJob(): Promise<CoupangWriteJobPayload | null> {
  const response = await workerFetch('/api/coupang/write-jobs/claim', { method: 'POST' })
  const data = await response.json()
  return data?.job ?? null
}

/**
 * 쓰기 잡 결과 보고.
 * POST /api/coupang/write-jobs/[jobId]/report
 */
export async function reportWriteJob(
  jobId: string,
  body: {
    status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED'
    results?: unknown[]
    error?: string
  }
): Promise<void> {
  await workerFetch(`/api/coupang/write-jobs/${jobId}/report`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** 쿠팡 재고 API 로 수집한 행 하나. productId/productName/optionName 은 없다 — 앱이 이력 역산으로 채운다. */
export type InventoryApiRowPayload = {
  optionId: string
  skuId: string | null
  orderableQuantity: number | null
  salesQty30d: number | null
}

export type UploadInventoryRowsResult = {
  success: boolean
  fileType: string
  totalRows: number
  insertedRows: number
  skippedUnresolved: number
  unresolvedOptionIds: string[]
  error?: string
}

/**
 * 쿠팡 재고 API rows 업로드 (application/json)
 * POST /api/inventory/upload-worker
 *
 * 워커는 Prisma 의존이 없어 productId/productName/optionName 을 못 채운다
 * (worker/package.json 참조) — 앱이 resolveOptionIdentity() 로 채운다. apiProductMap 은
 * 이력으로 못 채운 옵션이 남았을 때만(buildApiProductMap() 호출 후) 동봉한다.
 */
export async function uploadInventoryRows(params: {
  workspaceId: string
  fileType: string
  snapshotDate?: string
  rows: InventoryApiRowPayload[]
  apiProductMap?: Record<string, ApiOptionIdentity>
  truncated?: boolean
}): Promise<UploadInventoryRowsResult> {
  const url = `${getBaseUrl()}/api/inventory/upload-worker`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-worker-api-key': getWorkerApiKey(),
    },
    body: JSON.stringify({
      workspaceId: params.workspaceId,
      fileType: params.fileType,
      source: 'API',
      snapshotDate: params.snapshotDate,
      rows: params.rows,
      apiProductMap: params.apiProductMap,
      truncated: params.truncated,
    }),
  })

  if (!response.ok) {
    const body = await response.text()
    throw new Error(`API 요청 실패 [${response.status}]: /api/inventory/upload-worker — ${body}`)
  }

  return response.json()
}

// ─── 스마트스토어 N배송 판매 수집 ────────────────────────────────────────────────

export type NaverNbaesongPlanItem = {
  spaceId: string
  credentialId: string
  /** 이번 일정에 든 스토어의 키만. null = 앱에서 복호화 실패 */
  secrets: Record<string, NaverCommerceStoreSecret> | null
  stores: { key: string; days: string[] }[]
}

/** N배송 API 는 space 워커 토큰만 받는다 — 토큰을 주면 WORKER_API_KEY 대신 쓴다. */
const withKey = (apiKey?: string): RequestInit =>
  apiKey ? { headers: { 'x-worker-api-key': apiKey } } : {}

/** GET /api/collection/naver-nbaesong/plan */
export async function getNaverNbaesongPlan(
  apiKey?: string
): Promise<{ items: NaverNbaesongPlanItem[] }> {
  const response = await workerFetch('/api/collection/naver-nbaesong/plan', withKey(apiKey))
  const data = await response.json()
  return { items: data?.items ?? [] }
}

/** POST /api/collection/naver-nbaesong/ingest — orders 는 NaverProductOrder[] (paymentDate 원문 그대로) */
export async function postNaverNbaesongIngest(
  body: {
    spaceId: string
    storeKey: string
    dayKst: string
    orders: unknown[]
  },
  apiKey?: string
): Promise<void> {
  await workerFetch('/api/collection/naver-nbaesong/ingest', {
    ...withKey(apiKey),
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** POST /api/collection/naver-nbaesong/finish */
export async function postNaverNbaesongFinish(
  body: {
    spaceId: string
    storeKey: string
    attempted: string[]
    ok: string[]
    error?: string
  },
  apiKey?: string
): Promise<void> {
  await workerFetch('/api/collection/naver-nbaesong/finish', {
    ...withKey(apiKey),
    method: 'POST',
    body: JSON.stringify(body),
  })
}

// ─── 채널 주문 관측(네이버·쿠팡) ─────────────────────────────────────────────────

export type ChannelOrdersPlanItem = {
  channelId: string
  adapter: string
  storeKey: string | null
}
export type ChannelOrdersStart = {
  operationId: string
  storeKey: string | null
  windows: { from: string; to: string }[]
  /** 네이버 — 복호화된 키. null = 앱에서 복호화 실패·스토어 없음 */
  secret?: NaverCommerceStoreSecret | null
  /** 쿠팡 — 비밀 아님. 워커 자격증명과 대조한다. */
  vendorId?: string | null
  /** REFRESH — 다시 읽을 주문번호(서버가 미종결 줄에서 골라 준다). windows 는 오지 않는다. */
  orders?: string[]
}
export type ChannelOrdersFinish =
  | {
      operationId: string
      success: boolean
      through?: string
      pagesRequested: number
      pagesIngested: number
      rows: number
      errorCode?: string
    }
  | {
      operationId: string
      success: boolean
      periodFrom: string
      periodTo: string
      pagesRequested: number
      pagesReceived: number
      structureOk: boolean
      errorCode?: string
    }
  | {
      operationId: string
      success: boolean
      cancelledOrderIds: string[]
      failedOrders: number
      errorCode?: string
    }

/** GET /api/collection/channel-orders/plan — Space 워커 토큰(N배송과 같은 토큰) */
export async function getChannelOrdersPlan(
  apiKey?: string
): Promise<{ items: ChannelOrdersPlanItem[] }> {
  const response = await workerFetch('/api/collection/channel-orders/plan', withKey(apiKey))
  const data = await response.json()
  return { items: data?.items ?? [] }
}

/** POST /api/collection/channel-orders/plan — 실행 시작(409 busy·404 는 WorkerApiError.status) */
export async function startChannelOrders(
  body: { channelId: string; kind: 'OBSERVE' | 'FULL_SCAN' | 'REFRESH' },
  apiKey?: string
): Promise<ChannelOrdersStart> {
  const response = await workerFetch('/api/collection/channel-orders/plan', {
    ...withKey(apiKey),
    method: 'POST',
    body: JSON.stringify(body),
  })
  return response.json()
}

/** POST /api/collection/channel-orders/ingest — lines 는 300행 이하 */
export async function ingestChannelOrders(
  body: { operationId: string; lines: unknown[] },
  apiKey?: string
): Promise<void> {
  await workerFetch('/api/collection/channel-orders/ingest', {
    ...withKey(apiKey),
    method: 'POST',
    body: JSON.stringify(body),
  })
}

/** POST /api/collection/channel-orders/finish */
export async function finishChannelOrders(
  body: ChannelOrdersFinish,
  apiKey?: string
): Promise<{ accepted: boolean; status: string }> {
  const response = await workerFetch('/api/collection/channel-orders/finish', {
    ...withKey(apiKey),
    method: 'POST',
    body: JSON.stringify(body),
  })
  return response.json()
}
