/**
 * Hermes 실행 칸(lane) 조회·uncertain 해제·분리 모드 전환(운영자 스크립트). 해제·전환은 AdminAuditLog 에 남는다.
 *   npx tsx scripts/agent-lane.ts list [--agent <agentId>]
 *   npx tsx scripts/agent-lane.ts clear --agent <agentId> --lane <all|trusted|untrusted> --actor <운영자> --reason "<사유>"
 *   npx tsx scripts/agent-lane.ts clear ... --force-busy   (uncertain 아닌 busy 칸 — 턴이 RUNNING 이 아니고 칸 갱신 후 30분 이상일 때만)
 *   npx tsx scripts/agent-lane.ts token --id <workerTokenId> --trust <trusted|untrusted|none> --actor <운영자> --reason "<사유>"
 *   npx tsx scripts/agent-lane.ts mode --agent <agentId> --to <all|split> --actor <운영자> --reason "<사유>"
 * 필요 env: DATABASE_URL. clear 는 기본 uncertain 칸만, --force-busy 는 위 조건의 busy 칸도 푼다. 모두 Hermes run 종료를 먼저 확인할 것.
 * mode 는 모든 칸이 비어 있고 uncertain 이 없을 때만 되며, 에이전트별 advisory 잠금 아래에서 확인한다.
 */
import { config } from 'dotenv'

config({ path: '.env.local' })

const [cmd, ...rest] = process.argv.slice(2)
function arg(name: string): string {
  const i = rest.indexOf(`--${name}`)
  const v = i >= 0 ? rest[i + 1] : undefined
  if (!v || v.startsWith('--')) throw new Error(`--${name} 필요`)
  return v
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL 필요')
  const { clearLane, listLanes, setTokenTrust, switchLaneMode } =
    await import('../src/lib/agent/turns/lane')
  if (cmd === 'list') {
    const rows = await listLanes(rest.includes('--agent') ? arg('agent') : undefined)
    if (rows.length === 0) console.log('칸 없음')
    for (const r of rows)
      console.log(
        `${r.agentId} lane=${r.lane} busy=${r.busyTurnId ?? '-'} uncertain=${r.uncertainAt?.toISOString() ?? '-'}(turn ${r.uncertainTurnId ?? '-'}) updated=${r.updatedAt.toISOString()}`
      )
  } else if (cmd === 'clear') {
    console.warn(
      '경고: 칸 해제 전에 Hermes에서 해당 run이 종료되었는지 먼저 확인해야 합니다(uncertain·--force-busy 모두 해당).'
    )
    const res = await clearLane(arg('agent'), arg('lane'), arg('actor'), arg('reason'), {
      forceBusy: rest.includes('--force-busy'),
    })
    console.log(res.ok ? '칸 해제됨' : `거부: ${res.error}`)
    if (!res.ok) process.exitCode = 1
  } else if (cmd === 'token') {
    const t = arg('trust')
    if (t !== 'trusted' && t !== 'untrusted' && t !== 'none')
      throw new Error('--trust 는 trusted|untrusted|none')
    const res = await setTokenTrust(arg('id'), t === 'none' ? null : t, arg('actor'), arg('reason'))
    console.log(res.ok ? '토큰 등급 변경됨' : `거부: ${res.error}`)
    if (!res.ok) process.exitCode = 1
  } else if (cmd === 'mode') {
    const res = await switchLaneMode(
      arg('agent'),
      arg('to') as 'all' | 'split',
      arg('actor'),
      arg('reason')
    )
    console.log(res.ok ? '전환됨(또는 이미 같은 모드)' : `거부: ${res.error}`)
    if (!res.ok) process.exitCode = 1
  } else {
    throw new Error('사용법: list | clear | token | mode (파일 머리 주석 참고)')
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
  .finally(async () => {
    const { prisma } = await import('../src/lib/prisma')
    await prisma.$disconnect()
  })
