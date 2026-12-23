/**
 * feedback_submit — 실 DB(로컬 Supabase/dev). 동시성·공유 한도(문의 대화 기준).
 * after·triage 와 문의 접수 코어(submitTrustedInquiry)는 대화 행만 만드는 스텁으로 대체. DATABASE_URL 이 없으면 건너뛴다.
 */
jest.mock('next/server', () => ({ after: jest.fn() }))
jest.mock('@/lib/inquiry/ai-triage', () => ({ runTriageAfterSubmit: jest.fn() }))
jest.mock('@/lib/inquiry/submit', () => ({
  submitTrustedInquiry: jest.fn(
    async (
      tx: import('@/generated/prisma/client').Prisma.TransactionClient,
      args: { requesterSpaceId: string; expectedSpaceId: string }
    ) => {
      const form = await tx.inquiryForm.findFirstOrThrow({
        where: { spaceId: args.expectedSpaceId },
      })
      const row = await tx.inquiryConversation.create({
        data: {
          spaceId: form.spaceId,
          formId: form.id,
          source: 'agent',
          requesterSpaceId: args.requesterSpaceId,
          ipHash: 'unknown',
          consentAt: new Date(),
        },
      })
      return { ok: true, conversationId: row.id, status: row.status }
    }
  ),
}))
import { prisma } from '@/lib/prisma'
import { feedbackSubmitTool } from '../feedback-tools'
import { runTool } from '../run-tool'
import type { McpToolContext } from '../types'

const d = process.env.DATABASE_URL ? describe : describe.skip
const SPACE = 'e2e00000-0000-4000-8000-0000000000f1'
const OTHER = 'e2e00000-0000-4000-8000-0000000000f2'
const AG1 = 'e2e00000-0000-4000-8000-0000000000a1'
const AG2 = 'e2e00000-0000-4000-8000-0000000000a2'
const AG3 = 'e2e00000-0000-4000-8000-0000000000a3'
const USER = 'e2e00000-0000-4000-8000-0000000000b1'
const TARGET = 'e2e00000-0000-4000-8000-0000000000f3'
const FORM_UUID = 'e2e00000-0000-4000-8000-0000000000c1'

const ctx = (spaceId: string, agentId: string): McpToolContext => ({
  spaceId,
  actor: { type: 'agent', id: agentId },
  scopes: ['feedback:write'],
  workId: 'wk_e2e',
  requesterUserId: null,
  requesterSlackUserId: null,
  decryptedCredentialIds: [],
})
const input = { type: 'BUG', feature: 'f', steps: 's', expected: 'e', actual: 'a' }
const submit = (spaceId: string, agentId: string) =>
  runTool(feedbackSubmitTool, ctx(spaceId, agentId), input)
const count = (spaceId: string) =>
  prisma.inquiryConversation.count({ where: { source: 'agent', requesterSpaceId: spaceId } })

d('feedback_submit (실 DB)', () => {
  beforeAll(async () => {
    for (const id of [SPACE, OTHER, TARGET]) {
      await prisma.space.upsert({
        where: { id },
        update: {},
        create: { id, name: `E2E ${id}`, type: 'ORGANIZATION' },
      })
    }
    for (const [id, spaceId, name] of [
      [AG1, SPACE, '에이전트1'],
      [AG2, SPACE, '에이전트2'],
      [AG3, OTHER, '에이전트3'],
    ] as const) {
      await prisma.spaceAgent.upsert({
        where: { id },
        update: {},
        create: { id, spaceId, name, kind: 'agent', scopes: ['feedback:write'] },
      })
    }
    await prisma.user.upsert({
      where: { id: USER },
      update: {},
      create: { id: USER, email: 'e2e-feedback@example.invalid' },
    })
    for (const spaceId of [SPACE, OTHER]) {
      const exists = await prisma.spaceMember.findFirst({ where: { spaceId, userId: USER } })
      if (!exists)
        await prisma.spaceMember.create({ data: { spaceId, userId: USER, role: 'OWNER' } })
    }
    await prisma.inquiryForm.upsert({
      where: { uuid: FORM_UUID },
      update: {},
      create: { uuid: FORM_UUID, spaceId: TARGET, name: 'E2E', fields: {} },
    })
    process.env.WORKDECK_INQUIRY_SPACE_ID = TARGET
    process.env.NEXT_PUBLIC_INQUIRY_FORM_ID = FORM_UUID
  })
  afterAll(async () => {
    await prisma.inquiryConversation.deleteMany({ where: { spaceId: TARGET } })
    await prisma.inquiryForm.deleteMany({ where: { spaceId: TARGET } })
    await prisma.toolAuditLog.deleteMany({ where: { spaceId: { in: [SPACE, OTHER] } } })
    await prisma.spaceAgent.deleteMany({ where: { id: { in: [AG1, AG2, AG3] } } })
    await prisma.user.deleteMany({ where: { id: USER } })
    await prisma.space.deleteMany({ where: { id: { in: [SPACE, OTHER, TARGET] } } })
    await prisma.$disconnect()
  })

  it('같은 Space 에 에이전트 2개가 동시에 11건 → 10건만 저장(한도 공유), 다른 Space 는 영향 없음', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 11 }, (_, i) => submit(SPACE, i % 2 ? AG1 : AG2))
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10)
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
    expect(await count(SPACE)).toBe(10)
    // 거부 뒤에도 늘지 않고, 다른 Space 는 별도 한도
    await expect(submit(SPACE, AG1)).rejects.toThrow()
    expect(await count(SPACE)).toBe(10)
    await expect(submit(OTHER, AG3)).resolves.toMatchObject({ status: 'NEW' })
  })
})
