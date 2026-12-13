/** 응답별 사용량 기록 멱등성 e2e — 실 DB. */
import { prisma } from '@/lib/prisma'
import { recordResponseUsage, todayKst } from '../usage'

const RUN = Boolean(process.env.DATABASE_URL)
const d = RUN ? describe : describe.skip

const SPACE_ID = 'e2e00000-0000-4000-8000-0000000000e1'
const KEY = 'turn:e2e-usage:resp:0'
const base = {
  spaceId: SPACE_ID,
  idempotencyKey: KEY,
  model: 'claude-x',
  actor: { type: 'system' as const, id: 'workdeck-agent' },
  requesterUserId: null,
  workId: 'wk_e2e_usage',
  inputTokens: 100,
  outputTokens: 20,
}

d('recordResponseUsage (실 DB)', () => {
  const cleanup = async () => {
    await prisma.usageEvent.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.agentLlmUsage.deleteMany({ where: { spaceId: SPACE_ID } })
    await prisma.space.deleteMany({ where: { id: SPACE_ID } })
  }
  beforeAll(async () => {
    await cleanup()
    await prisma.space.create({ data: { id: SPACE_ID, name: 'E2E Usage', type: 'PERSONAL' } })
  })
  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  it('같은 키 두 번 → UsageEvent 1행, 일일 토큰 1회만 증가', async () => {
    expect(await recordResponseUsage(undefined, base)).toBe(true)
    expect(await recordResponseUsage(undefined, base)).toBe(false)
    expect(await prisma.usageEvent.count({ where: { idempotencyKey: KEY } })).toBe(1)
    const row = await prisma.agentLlmUsage.findUnique({
      where: { spaceId_date: { spaceId: SPACE_ID, date: todayKst() } },
    })
    expect(row).toMatchObject({ inputTokens: 100, outputTokens: 20 })
  })

  it('같은 키를 동시에 불러도 한 번만 기록한다', async () => {
    const key = 'turn:e2e-usage:resp:race'
    const rs = await Promise.all(
      [1, 2, 3].map(() => recordResponseUsage(undefined, { ...base, idempotencyKey: key }))
    )
    expect(rs.filter(Boolean)).toHaveLength(1)
    expect(await prisma.usageEvent.count({ where: { idempotencyKey: key } })).toBe(1)
  })
})
