import crypto from 'node:crypto'
import { maskSecrets } from '@/lib/agent/audit'
import { ToolUserError } from '@/lib/agent/tools/errors'
import { loadSpaceCredential, recordCredentialError } from './space-credential'

/**
 * 네이버 검색광고 API 클라이언트 — 조회 전용.
 * 자격증명은 Space 암호화 자격증명(provider 'naver-searchad')에서 읽는다. 키 1벌로 여러 광고 계정을 조회하고,
 * 계정은 X-Customer(검색광고 CUSTOMER_ID, 통합 광고계정번호 아님)로 고른다.
 * 경로·서명은 공식 샘플(naver/searchad-apidoc python·php)을 따른다 — 스펙 JSON의 `/api` 접두는 내부 경로라 쓰지 않는다.
 */
export const PROVIDER = 'naver-searchad'
export const BASE_URL = 'https://api.searchad.naver.com'
const TIMEOUT_MS = 20_000
const MAX_429_RETRIES = 2
// 응답 본문 상한 — 대용량 보고서가 함수 메모리·시간을 다 쓰지 않게 한다.
const MAX_BODY_BYTES = 10 * 1024 * 1024

export interface NaverSecret {
  apiKey: string
  secretKey: string
}
// customers: 브랜드 키 → 검색광고 CUSTOMER_ID. 도구 입력으로는 브랜드만 받는다(임의 customerId로 X-Customer 를 바꿀 수 없게).
// managerCustomerId: API 키를 발급한 계정. /customer-links 조회와 자격증명 점검에만 쓴다.
export interface NaverConfig {
  defaultBrand?: string
  managerCustomerId: string
  customers: Record<string, string>
}
export interface NaverCred {
  id: string
  secret: NaverSecret
  config: NaverConfig
}

type Query = Record<string, string | number | undefined>

export class NaverApiError extends ToolUserError {
  status?: number
  code?: number
  /** 다시 하면 될 수 있는 오류에만 true 를 명시한다. */
  retryable: boolean
  constructor(message: string, info: { status?: number; code?: number; retryable?: boolean } = {}) {
    super(message)
    this.name = 'NaverApiError'
    this.status = info.status
    this.code = info.code
    this.retryable = info.retryable ?? false
  }
}

/** 데이터 없는 날 — 400 이면서 code 10004 */
export function isNaverNoData(err: unknown): boolean {
  return err instanceof NaverApiError && err.status === 400 && err.code === 10004
}

export function isNaverTransient(err: unknown): boolean {
  return err instanceof NaverApiError && err.retryable === true
}

export async function loadNaverCred(spaceId: string, audit: string[]): Promise<NaverCred> {
  const c = await loadSpaceCredential<NaverSecret>(spaceId, PROVIDER, audit)
  const config = c.config as Partial<NaverConfig>
  return {
    id: c.id,
    secret: c.secret,
    config: {
      defaultBrand: config.defaultBrand,
      managerCustomerId: config.managerCustomerId ?? '',
      customers: config.customers ?? {},
    },
  }
}

export function resolveCustomer(config: NaverConfig, brand?: string): string {
  const selected = brand || config.defaultBrand
  if (!selected) throw new ToolUserError('brand가 필요합니다(기본 브랜드 미설정)')
  const id = Object.hasOwn(config.customers ?? {}, selected)
    ? config.customers[selected]
    : undefined
  if (!id) throw new ToolUserError(`알 수 없는 네이버 광고 브랜드: ${selected}`)
  return id
}

/** 서명 원문은 `{timestamp}.{METHOD}.{path}` — 쿼리스트링은 넣지 않는다. */
export function sign(secretKey: string, timestamp: string, method: string, path: string): string {
  return crypto
    .createHmac('sha256', secretKey)
    .update(`${timestamp}.${method}.${path}`)
    .digest('base64')
}

function headers(secret: NaverSecret, customerId: string, method: string, path: string) {
  const ts = String(Date.now())
  return {
    'Content-Type': 'application/json; charset=UTF-8',
    'X-Timestamp': ts,
    'X-API-KEY': secret.apiKey,
    'X-Customer': customerId,
    'X-Signature': sign(secret.secretKey, ts, method, path),
  }
}

/**
 * 서명 요청 1건. 429(광고주별 동적 제한)는 짧게 최대 2회 재시도한다 — 서버리스 시간 제한 안에서 끝내야 한다.
 * 비-JSON 응답(리포트 TSV)은 text 로 돌려준다.
 * 리다이렉트는 따라가지 않는다 — 서명 헤더(X-API-KEY)가 다른 호스트로 새지 않게 3xx 는 오류로 본다.
 */
export async function naverRequest(
  secret: NaverSecret,
  customerId: string,
  method: 'GET' | 'POST',
  path: string,
  opts: { query?: Query; body?: unknown; url?: string; timeoutMs?: number } = {}
): Promise<unknown> {
  const url = new URL(opts.url ?? `${BASE_URL}${path}`)
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v))
  }
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await fetch(url, {
        method,
        headers: headers(secret, customerId, method, path),
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
      })
    } catch (err) {
      // 오류 객체에 요청 URL(리포트 authtoken 포함)이 섞일 수 있어 원문을 쓰지 않는다.
      throw new NaverApiError(
        err instanceof Error && err.name === 'TimeoutError'
          ? '네이버 검색광고 API 응답이 없습니다(시간 초과)'
          : '네이버 검색광고 API에 연결하지 못했습니다',
        { retryable: true }
      )
    }
    if (res.status === 429 && attempt < MAX_429_RETRIES) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)))
      continue
    }
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
      throw new NaverApiError('네이버 검색광고 응답이 너무 큽니다(10MB 초과)')
    }
    // 성공 응답의 본문이 끊기면 빈 응답(0행)으로 보이지 않게 오류로 올린다.
    const text = await res.text().catch(() => {
      if (!res.ok) return ''
      throw new NaverApiError('네이버 검색광고 응답 본문을 읽지 못했습니다', { retryable: true })
    })
    if (text.length > MAX_BODY_BYTES) {
      throw new NaverApiError('네이버 검색광고 응답이 너무 큽니다(10MB 초과)')
    }
    if (!res.ok) {
      let msg = `네이버 검색광고 API 요청 실패 (${res.status})`
      let code: number | undefined
      try {
        const j = JSON.parse(text) as {
          code?: unknown
          title?: string
          detail?: string
          message?: string
        }
        if (typeof j.code === 'number') code = j.code
        const detail = j.detail || j.title || j.message
        if (detail) msg = `${msg}: ${detail}`
      } catch {
        // 본문이 JSON 이 아니면 상태 코드만 쓴다.
      }
      throw new NaverApiError(maskSecrets(msg).slice(0, 500), {
        status: res.status,
        code,
        retryable: res.status === 429 || res.status >= 500,
      })
    }
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
}

/** 호출 실패를 자격증명 lastError 에 남기고 다시 던진다. */
export async function withCredError<T>(cred: NaverCred, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof NaverApiError) await recordCredentialError(cred.id, err.message)
    throw err
  }
}

/**
 * 리포트 downloadUrl 은 네이버 응답에서 오지만 서명 헤더를 실어 보내므로 https·searchad.naver.com 호스트만 허용한다.
 * 실제 다운로드 호스트는 키 발급 후 실측으로 확인할 것(다르면 여기서 막혀 드러난다).
 */
export function assertDownloadUrl(raw: string): string {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    throw new NaverApiError('리포트 다운로드 주소가 올바르지 않습니다')
  }
  if (
    u.protocol !== 'https:' ||
    !(u.hostname === 'searchad.naver.com' || u.hostname.endsWith('.searchad.naver.com'))
  ) {
    throw new NaverApiError('허용하지 않는 리포트 다운로드 주소입니다')
  }
  return u.toString()
}

/** 대용량 리포트 TSV(헤더 없음) → 행 배열. */
export function parseTsv(text: string): string[][] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.length > 0)
    .map((l) => l.split('\t'))
}

export type NaverReportJob = {
  reportJobId: number
  status: string
  downloadUrl?: string
  reportTp?: string
}
export const REPORT_PENDING: ReadonlySet<string> = new Set([
  'REGIST',
  'RUNNING',
  'WAITING',
  'AGGREGATING',
])

function asJob(v: unknown): NaverReportJob {
  const j = v as Partial<NaverReportJob> | null
  if (!j || typeof j !== 'object' || !j.reportJobId || typeof j.status !== 'string') {
    throw new ToolUserError('네이버 보고서 응답 형식이 올바르지 않습니다')
  }
  return j as NaverReportJob
}

/** statDate 는 YYYY-MM-DD */
export async function createStatReport(
  secret: NaverSecret,
  customerId: string,
  reportTp: string,
  statDate: string,
  timeoutMs?: number
): Promise<NaverReportJob> {
  return asJob(
    await naverRequest(secret, customerId, 'POST', '/stat-reports', {
      body: { reportTp, statDt: statDate.replaceAll('-', '') },
      timeoutMs,
    })
  )
}

export async function getStatReportJob(
  secret: NaverSecret,
  customerId: string,
  reportJobId: string | number,
  timeoutMs?: number
): Promise<NaverReportJob> {
  return asJob(
    await naverRequest(secret, customerId, 'GET', `/stat-reports/${String(reportJobId)}`, {
      timeoutMs,
    })
  )
}

export async function downloadStatReport(
  secret: NaverSecret,
  customerId: string,
  downloadUrl: string,
  timeoutMs?: number
): Promise<string[][]> {
  const text = await naverRequest(secret, customerId, 'GET', '/report-download', {
    url: assertDownloadUrl(downloadUrl),
    timeoutMs,
  })
  if (text === null) return []
  if (typeof text !== 'string') throw new NaverApiError('보고서 다운로드 응답이 TSV 가 아닙니다')
  return parseTsv(text)
}

/**
 * 자격증명 저장·점검용 가벼운 확인 — API 키 계정과 매핑된 각 광고 계정으로 캠페인 목록을 1번씩 조회한다.
 * 하나라도 실패하면 throw(저장하지 않는다).
 */
export async function verifyNaverCred(
  secret: NaverSecret,
  config: Pick<NaverConfig, 'customers' | 'managerCustomerId'>
): Promise<void> {
  if (!Object.keys(config.customers).length) {
    throw new NaverApiError('연결할 광고 계정(customers)이 없습니다')
  }
  const ids = new Set([config.managerCustomerId, ...Object.values(config.customers)])
  for (const customerId of ids) {
    if (customerId) await naverRequest(secret, customerId, 'GET', '/ncc/campaigns')
  }
}
