/**
 * 에이전트 정책 규칙 등록·조회·비활성(운영자 스크립트). 규칙 종류는 src/lib/agent/policy/check.ts 참고.
 *   npx tsx scripts/agent/policy-rule.ts list --space <spaceId>
 *   npx tsx scripts/agent/policy-rule.ts add --space <spaceId> --kind amount_max_krw --params '{"maxKrw":1000000}' [--effect reject|require_approval]
 *   npx tsx scripts/agent/policy-rule.ts add --space <spaceId> --kind ads_quiet_hours      (params 생략 시 KST 21~08, meta-ads.·google-marketing.·coupang-ads.execution.)
 *   npx tsx scripts/agent/policy-rule.ts add --space <spaceId> --kind banned_words --params '{"words":["완치","무료증정"]}'
 *   npx tsx scripts/agent/policy-rule.ts disable --space <spaceId> --id <ruleId>
 * 필요 env: DATABASE_URL. 비상 정지는 서버 env AGENT_POLICY_DISABLED=1.
 */
import { config } from 'dotenv'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../src/generated/prisma/client'

config({ path: '.env.local' })

const [cmd, ...rest] = process.argv.slice(2)
function arg(name: string): string {
  const i = rest.indexOf(`--${name}`)
  const v = i >= 0 ? rest[i + 1] : undefined
  if (!v || v.startsWith('--')) throw new Error(`--${name} 필요`)
  return v
}
const has = (name: string) => rest.includes(`--${name}`)

const QUIET_HOURS_DEFAULT = {
  startHour: 21,
  endHour: 8,
  // 광고 변경 액션만 — coupang-ads.analysis.trigger 는 광고 변경이 아니므로 execution. 으로 좁힌다.
  actionTypePrefixes: ['meta-ads.', 'google-marketing.', 'coupang-ads.execution.'],
}

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL 필요')
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, max: 1 }) })

async function main() {
  const spaceId = arg('space')
  if (cmd === 'add') {
    // 인자 검증을 모두 끝낸 뒤에만 저장한다 — 모르는 kind·잘못된 params 는 거부.
    const { parsePolicyRuleInput } = await import('../../src/lib/agent/policy/check')
    const kind = arg('kind')
    const effect = has('effect') ? arg('effect') : 'reject'
    if (effect !== 'reject' && effect !== 'require_approval') {
      throw new Error('--effect 는 reject 또는 require_approval')
    }
    const raw = has('params')
      ? (JSON.parse(arg('params')) as unknown)
      : kind === 'ads_quiet_hours'
        ? QUIET_HOURS_DEFAULT
        : undefined
    if (raw === undefined) throw new Error('--params 필요')
    const params = parsePolicyRuleInput(kind, raw) as object
    const space = await prisma.space.findUnique({ where: { id: spaceId }, select: { name: true } })
    if (!space) throw new Error('Space 없음')
    const row = await prisma.agentPolicyRule.create({
      data: { spaceId, kind, params, effect, createdById: 'operator-script' },
      select: { id: true },
    })
    console.log(`등록: ${row.id} (${space.name}) ${kind} ${effect}`)
  } else if (cmd === 'disable') {
    const res = await prisma.agentPolicyRule.updateMany({
      where: { id: arg('id'), spaceId, enabled: true },
      data: { enabled: false },
    })
    console.log(res.count === 1 ? '비활성화됨' : '대상 없음(이미 비활성이거나 없는 id)')
  } else if (cmd === 'list') {
    const rows = await prisma.agentPolicyRule.findMany({
      where: { spaceId },
      select: { id: true, kind: true, effect: true, enabled: true, params: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    })
    console.table(rows.map((r) => ({ ...r, params: JSON.stringify(r.params) })))
  } else {
    throw new Error('사용법: list | add | disable')
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
