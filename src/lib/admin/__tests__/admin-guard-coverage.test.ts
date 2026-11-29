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
]

// 운영자 전원에게 열린 화면·API (requireOperator)
const OPERATOR_ONLY = new Set([
  'app/admin/page.tsx',
  'app/admin/account/page.tsx',
  'app/api/admin/account/audit/route.ts',
])

function walk(dir: string, name: string, out: string[] = []): string[] {
  const abs = join(ROOT, dir)
  if (!existsSync(abs)) return out
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) {
      if (e.name !== '__tests__') walk(rel, name, out)
    } else if (e.name === name) out.push(rel)
  }
  return out
}

const files = [...walk('app/api/admin', 'route.ts'), ...walk('app/admin', 'page.tsx')].sort()

test('어드민 파일이 존재한다', () => {
  expect(files.length).toBeGreaterThan(30)
})

test.each(files)('%s 에 권한 가드가 있다', (file) => {
  const src = readFileSync(join(ROOT, file), 'utf8')
  if (OPERATOR_ONLY.has(file)) {
    expect(src).toContain('requireOperator()')
    expect(src).not.toContain('requireAdminPermission(')
    return
  }
  const hit = PERMISSION_BY_PREFIX.find(([p]) => file.startsWith(`${p}/`))
  if (!hit) throw new Error(`${file}: 권한 매핑에 추가하세요`)
  const [, perm] = hit
  expect(src).toContain(`requireAdminPermission('${perm}')`)
  expect(src).not.toContain('requireOperator()')
  if (file.endsWith('route.ts')) {
    const handlers =
      src.match(/^export (async function|const) (GET|POST|PATCH|PUT|DELETE)\b/gm) ?? []
    const guards = src.match(/requireAdminPermission\(/g) ?? []
    expect(guards.length).toBeGreaterThanOrEqual(handlers.length)
  }
})
