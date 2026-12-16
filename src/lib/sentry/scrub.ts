import type { Breadcrumb, ErrorEvent, EventHint } from '@sentry/nextjs'

export const IGNORE_ERRORS = [
  'Failed to fetch',
  'Load failed',
  'NetworkError when attempting to fetch resource',
  'ResizeObserver loop',
  'AbortError',
  // Node 런타임 경고가 console.error 로 찍혀 cold start 마다 들어온다
  'ExperimentalWarning',
  'DeprecationWarning',
  // SheetJS 가 크기 칸이 0인 zip(채널 주문 엑셀)을 읽을 때 남기는 경고 — 파싱은 정상 진행(WORKDECK-APP-1G)
  'Bad uncompressed size',
]

const R = '[redacted]'
// 순서 중요: 토큰·JWT 먼저, 그다음 긴 숫자열(카드·계좌) → 주민/사업자/전화
const PATTERNS: RegExp[] = [
  // 가입 링크 토큰(?lead=)
  /[?&]lead=[^&#\s"']*/g,
  /eyJ[\w-]+\.[\w-]+\.[\w-]+/g,
  /Bearer\s+[\w.~+/=-]+/gi,
  /\b(?:sk_|sntrys_|sntryu_|wdk_)[\w-]+/g,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  /\b\d{3}-\d{2}-\d{5}\b/g,
  /\b\d{6}-?[1-4]\d{6}\b/g,
  /\b\d(?:[ -]?\d){12,18}\b/g,
  /(?:\+82[\s-]?)?0?1[016789][\s-]?\d{3,4}[\s-]?\d{4}\b/g,
  /\d{10,}/g,
  // 따옴표 안 한글 — 이름·주소가 주로 이 형태로 섞인다
  /(["'`])[^"'`\n]*[가-힣][^"'`\n]*\1/g,
  // 주소: "서울시 강남구", "테헤란로 1", "역삼동 12-3"
  /[가-힣]+(?:시|도)\s+[가-힣]+(?:구|군|시)/g,
  /[가-힣0-9]+(?:로|길|동|읍|면|리)\s*\d+(?:-\d+)?/g,
]

export function scrubText(s: string): string {
  // JSON 문자열 값은 키만 남긴다(구형 Safari 때문에 lookbehind 대신 캡처 그룹)
  let out = s.replace(/("[\w-]+"\s*:\s*)"(?:[^"\\]|\\.)*"/g, `$1${R}`)
  for (const p of PATTERNS) out = out.replace(p, R)
  return out.slice(0, 300)
}

const KEEP_TAGS = ['environment', 'runtime', 'release', 'transaction']
const KEEP_CONTEXTS = ['os', 'browser', 'runtime', 'trace', 'react', 'nextjs', 'cloud_resource']

function pick<T extends object>(obj: T | undefined, keys: string[]): Partial<T> | undefined {
  if (!obj) return obj
  return Object.fromEntries(Object.entries(obj).filter(([k]) => keys.includes(k))) as Partial<T>
}

export function scrubBreadcrumb(b: Breadcrumb): Breadcrumb {
  // console 브레드크럼 message 는 모든 인자를 이어붙인 값 → 첫 인자(라벨)만 남긴다
  let message = b.message
  if (b.category === 'console') {
    const first = (b.data as { arguments?: unknown[] } | undefined)?.arguments?.[0]
    message = typeof first === 'string' ? first : (message ?? '').split(/[\n{]/)[0]
  }
  const rest = { ...b, message: message ? scrubText(message) : message }
  delete rest.data
  return rest
}

export function scrubEvent<T extends ErrorEvent>(event: T, _hint?: EventHint): T {
  void _hint
  const values = event.exception?.values ?? []
  // attachStacktrace 로 console 이벤트에 붙는 합성 예외 — value 가 모든 인자를 이어붙인 문자열이라 라벨만 남긴다
  const synthetic = values.length > 0 && values.every((v) => v.mechanism?.synthetic === true)

  if (event.logger === 'console' && (values.length === 0 || synthetic)) {
    // captureConsole 은 모든 인자를 이어붙여 message 로 보낸다 → 첫 인자(라벨)만 남긴다
    const first = (event.extra as { arguments?: unknown[] } | undefined)?.arguments?.[0]
    const label =
      typeof first === 'string'
        ? first
        : (event.message ?? values[0]?.value ?? '').split(/[\n{]/)[0]
    event.message = label
    if (event.logentry) event.logentry = { message: label }
    for (const v of values) v.value = label
  }

  if (event.message) event.message = scrubText(event.message)
  if (event.logentry?.message) event.logentry.message = scrubText(event.logentry.message)

  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubText(ex.value)
    for (const f of ex.stacktrace?.frames ?? []) delete f.vars
  }

  event.tags = pick(event.tags, KEEP_TAGS) as typeof event.tags
  event.contexts = pick(event.contexts, KEEP_CONTEXTS) as typeof event.contexts
  // Next.js 가 request_path 에 쿼리까지 싣는다 — 가입 링크 토큰(?lead=)이 남지 않게 경로만 둔다.
  const nextjs = event.contexts?.nextjs as { request_path?: unknown } | undefined
  if (typeof nextjs?.request_path === 'string') {
    nextjs.request_path = nextjs.request_path.split('?')[0]
  }
  event.user = event.user?.id ? { id: event.user.id } : undefined
  delete event.request
  delete event.extra
  event.breadcrumbs = event.breadcrumbs?.map(scrubBreadcrumb)
  return event
}

// 트랜잭션은 URL·span 속성에 쿼리가 남는다 — 가입 링크 토큰(?lead=)만 지운다.
const LEAD_PARAM = /([?&]lead=)[^&#\s"']*/g
type TransactionLike = {
  request?: { url?: string; query_string?: unknown }
  contexts?: { trace?: { data?: Record<string, unknown> } }
  spans?: { description?: string; data?: Record<string, unknown> }[]
}
function scrubLeadData(data: Record<string, unknown> | undefined) {
  for (const [k, v] of Object.entries(data ?? {})) {
    if (typeof v === 'string' && data) data[k] = v.replace(LEAD_PARAM, `$1${R}`)
  }
}
export function scrubTransaction<T extends TransactionLike>(event: T): T {
  if (event.request?.url) event.request.url = event.request.url.replace(LEAD_PARAM, `$1${R}`)
  delete event.request?.query_string
  scrubLeadData(event.contexts?.trace?.data)
  for (const span of event.spans ?? []) {
    scrubLeadData(span.data)
    if (span.description) span.description = span.description.replace(LEAD_PARAM, `$1${R}`)
  }
  return event
}
