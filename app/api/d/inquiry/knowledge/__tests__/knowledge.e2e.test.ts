/** @jest-environment node */
/**
 * 응대 지식 통합 테스트 — 실제 dev DB 의 advisory lock·raw SQL 조건을 확인한다.
 * 실행: npx jest --config jest.config.e2e.ts app/api/d/inquiry/knowledge/__tests__/knowledge.e2e.test.ts --runInBand
 * (dev DB 직결이 IPv6 전용이라 EAGAIN 이면 reference_devdb_ipv6_pooler 의 pooler URL 로 DATABASE_URL 을 덮어쓴다)
 */
import path from 'path'
import { config } from 'dotenv'

config({ path: path.resolve(process.cwd(), '.env.local') })

import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { listKnowledgeGaps } from '@/lib/inquiry/knowledge-gaps'
import { DEFAULT_INQUIRY_FIELDS } from '@/lib/validations/inquiry'
import { POST } from '../route'

let spaceId = ''
jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({
    user: { id: 'u-e2e' },
    space: { id: spaceId },
    role: 'ADMIN',
  }),
}))

const post = (answer: string, question: string) =>
  POST(
    new NextRequest('http://localhost/api/d/inquiry/knowledge', {
      method: 'POST',
      body: JSON.stringify({ visibility: 'PUBLIC', brandId: null, question, answer }),
    })
  )

describe('응대 지식 (dev DB)', () => {
  let formId = ''

  beforeAll(async () => {
    const space = await prisma.space.create({ data: { name: 'inquiry-knowledge-e2e' } })
    spaceId = space.id
    const form = await prisma.inquiryForm.create({
      data: { spaceId, name: 'e2e', fields: DEFAULT_INQUIRY_FIELDS },
    })
    formId = form.id
  })

  afterAll(async () => {
    // Space 삭제 → 항목·폼·문의 cascade
    if (spaceId) await prisma.space.delete({ where: { id: spaceId } })
    await prisma.$disconnect()
  })

  it('합계 ~8,000자에서 1,500자 공개 POST 2개를 동시에 보내면 정확히 1개만 201', async () => {
    await prisma.inquiryKnowledgeItem.createMany({
      data: Array.from({ length: 4 }, (_, i) => ({
        spaceId,
        visibility: 'PUBLIC' as const,
        question: `q${i}`,
        answer: 'a'.repeat(2000),
      })),
    })
    const results = await Promise.all([post('b'.repeat(1500), 'n1'), post('c'.repeat(1500), 'n2')])
    expect(results.map((r) => r!.status).sort()).toEqual([201, 409])
    expect(await prisma.inquiryKnowledgeItem.count({ where: { spaceId } })).toBe(5)
  })

  it('답 못한 질문: 처리 후 다시 생기면 재노출, 오래된 건 page 6, 파기·스팸 제외', async () => {
    const base = Date.now() - 10 * 86_400_000
    const mk = (i: number, over: Record<string, unknown> = {}) => ({
      spaceId,
      formId,
      ipHash: 'h',
      consentAt: new Date(),
      knowledgeGapAt: new Date(base + i * 1000),
      createdAt: new Date(base + i * 1000),
      ...over,
    })
    // 새 갭 250건(최신) + 가장 오래된 갭 1건 → 오래된 건은 page 6 의 유일한 행
    await prisma.inquiryConversation.createMany({
      data: [mk(0, { summary: 'oldest' }), ...Array.from({ length: 250 }, (_, i) => mk(i + 10))],
    })
    await prisma.inquiryConversation.createMany({
      data: [
        mk(500, { summary: 'purged', rawPurgedAt: new Date() }),
        mk(501, { summary: 'spam', status: 'SPAM_SUSPECTED' }),
        mk(502, { summary: 'handled', knowledgeGapHandledAt: new Date() }),
      ],
    })
    const { gaps, total } = await listKnowledgeGaps(spaceId, 6)
    expect(total).toBe(251)
    expect(gaps.map((g) => g.summary)).toEqual(['oldest'])

    // 처리(무시)한 뒤 갭이 다시 생기면(knowledgeGapAt > knowledgeGapHandledAt) 목록에 돌아온다
    const handled = await prisma.inquiryConversation.findFirstOrThrow({
      where: { spaceId, summary: 'handled' },
    })
    await prisma.inquiryConversation.update({
      where: { id: handled.id },
      data: { knowledgeGapAt: new Date(Date.now() + 60_000) },
    })
    const after = await listKnowledgeGaps(spaceId, 1)
    expect(after.total).toBe(252)
    expect(after.gaps[0]!.summary).toBe('handled')
  })
})
