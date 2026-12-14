/** @jest-environment node */
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'

// 어드민 페이지·API 파일마다 메뉴 권한 가드가 걸렸는지 정적 검사한다.
// 새 파일이 생기면 아래 매핑에 추가해야 통과한다.
const ROOT = process.cwd()

const PERMISSION_BY_PREFIX: [string, string][] = [
  ['app/admin/users', 'USERS'],
  ['app/api/admin/users', 'USERS'],
  ['app/admin/subscriptions', 'SUBSCRIPTIONS'],
  ['app/api/admin/subscriptions', 'SUBSCRIPTIONS'],
  ['app/admin/billing', 'BILLING'],
  ['app/api/admin/billing', 'BILLING'],
  ['app/api/admin/spaces', 'BILLING'],
  ['app/admin/decks', 'DECKS'],
  ['app/admin/leads', 'LEADS'],
  ['app/api/admin/leads', 'LEADS'],
  ['app/admin/feedback', 'FEEDBACK'],
  ['app/api/admin/feedback', 'FEEDBACK'],
  ['app/admin/templates', 'TEMPLATES'],
  ['app/admin/hiring-upload-sweep', 'TEMPLATES'],
  ['app/api/admin/hiring-templates', 'TEMPLATES'],
  ['app/admin/opening-migrations', 'OPENING_MIGRATIONS'],
  ['app/api/admin/opening-migrations', 'OPENING_MIGRATIONS'],
  ['app/admin/integrations', 'INTEGRATIONS'],
  ['app/api/admin/platform', 'INTEGRATIONS'],
  ['app/admin/recovery', 'RECOVERY'],
  ['app/api/admin/recovery-key', 'RECOVERY'],
  ['app/admin/errors', 'ERRORS'],
  ['app/api/admin/errors', 'ERRORS'],
  ['app/admin/operators', 'OPERATORS'],
  ['app/api/admin/operators', 'OPERATORS'],
  ['app/admin/notices', 'NOTICES'],
  ['app/api/admin/notices', 'NOTICES'],
]

// 가드 대상이 아닌 파일(명시 허용)
const ALLOWLIST: Record<string, string> = {
  'app/admin/layout.tsx':
    '레이아웃은 requireOperator 로 운영자 여부만 확인(메뉴별 권한은 각 페이지가 건다)',
}

// 운영자 전원에게 열린 화면·API (requireOperator)
const OPERATOR_ONLY = new Set([
  'app/admin/page.tsx',
  'app/admin/account/page.tsx',
  'app/api/admin/account/audit/route.ts',
])

function walk(dir: string, out: string[] = []): string[] {
  const abs = join(ROOT, dir)
  if (!existsSync(abs)) return out
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) {
      if (e.name !== '__tests__') walk(rel, out)
    } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

/** 위반 사유 목록(빈 배열이면 통과). 주석은 제거하고 `await` 호출만 센다. */
export function checkSource(file: string, raw: string, expected: string | null): string[] {
  const src = stripComments(raw)
  const problems: string[] = []
  const keys = [...src.matchAll(/await requireAdminPermission\('([A-Z_]+)'\)/g)].map((m) => m[1])
  const opCalls = (src.match(/await requireOperator\(\)/g) ?? []).length
  if (expected === null) {
    if (opCalls < 1) problems.push('requireOperator 호출 없음')
    if (keys.length) problems.push('requireAdminPermission 이 있으면 안 됨')
  } else {
    if (keys.length < 1) problems.push('requireAdminPermission 호출 없음')
    for (const k of keys) if (k !== expected) problems.push(`키 ${k} != ${expected}`)
    if (opCalls) problems.push('requireOperator 가 남아 있음')
  }
  if (/route\.ts$/.test(file)) {
    const handlers =
      src.match(
        /^export\s+(?:async\s+)?(?:function|const)\s+(?:GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)\b/gm
      ) ?? []
    const reExported = [...src.matchAll(/^export\s*\{([^}]*)\}/gm)]
      .flatMap((m) => m[1].split(','))
      .filter((x) => /\bas\s+(GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)\b/.test(x))
    const n = handlers.length + reExported.length
    if (n < 1) problems.push('HTTP 핸들러를 찾지 못함')
    if (keys.length + opCalls < n) problems.push(`핸들러 ${n}개 > 가드 ${keys.length + opCalls}개`)
  }
  return problems
}

function expectedFor(file: string): string | null | undefined {
  if (OPERATOR_ONLY.has(file)) return null
  return PERMISSION_BY_PREFIX.find(([p]) => file.startsWith(`${p}/`))?.[1]
}

const files = [...walk('app/api/admin'), ...walk('app/admin')].sort()

test('어드민 파일이 존재한다', () => {
  expect(files.length).toBeGreaterThan(30)
})

test.each(files)('%s 에 권한 가드가 있다', (file) => {
  if (ALLOWLIST[file]) return
  const expected = expectedFor(file)
  if (expected === undefined) throw new Error(`${file}: 권한 매핑에 추가하세요`)
  expect(checkSource(file, readFileSync(join(ROOT, file), 'utf8'), expected)).toEqual([])
})

describe('checkSource 자체 검증', () => {
  const route = (body: string) => `import x from 'y'\n${body}`
  test('두 번째 핸들러의 키가 틀리면 거부', () => {
    const src = route(
      "export async function GET() { await requireAdminPermission('USERS') }\nexport async function POST() { await requireAdminPermission('BILLING') }"
    )
    expect(checkSource('a/route.ts', src, 'USERS').length).toBeGreaterThan(0)
  })
  test('주석 안의 가드는 인정하지 않음', () => {
    const src = route("// await requireAdminPermission('USERS')\nexport async function GET() {}")
    expect(checkSource('a/route.ts', src, 'USERS').length).toBeGreaterThan(0)
  })
  test('핸들러 2개에 가드 1개면 거부', () => {
    const src = route(
      "/** await requireAdminPermission('USERS') */\nexport async function GET() { await requireAdminPermission('USERS') }\nexport const POST = async () => {}"
    )
    expect(checkSource('a/route.ts', src, 'USERS').length).toBeGreaterThan(0)
  })
  test('re-export 핸들러도 센다', () => {
    const g = "await requireAdminPermission('USERS')"
    const two = route(`const h = async () => { ${g}; ${g} }\nexport { h as GET, h as POST }`)
    expect(checkSource('a/route.ts', two, 'USERS')).toEqual([])
    const one = route(`const h = async () => { ${g} }\nexport { h as GET, h as POST }`)
    expect(checkSource('a/route.ts', one, 'USERS').length).toBeGreaterThan(0)
  })
  test('정상 소스는 통과', () => {
    const src = route("export async function GET() { await requireAdminPermission('USERS') }")
    expect(checkSource('a/route.ts', src, 'USERS')).toEqual([])
  })
})
