/** @jest-environment node */
/**
 * 동시 제출 통합 테스트 — 실제 dev DB 의 advisory lock 으로 IP 제한이 동시 요청에서도 지켜지는지 확인한다.
 * 실행: npx jest --config jest.config.e2e.ts src/lib/inquiry/__tests__/submit-concurrency.e2e.test.ts --runInBand
 * (dev DB 직결이 IPv6 전용이라 EAGAIN 이면 reference_devdb_ipv6_pooler 의 pooler URL 로 DATABASE_URL 을 덮어쓴다)
 */
import path from 'path'
import { config } from 'dotenv'

config({ path: path.resolve(process.cwd(), '.env.local') })
process.env.INQUIRY_HMAC_KEY ||= 'd'.repeat(64)
process.env.ENCRYPTION_KEY_V1 ||= 'e'.repeat(64) // .env.local 에 없을 때만 쓰는 테스트 전용 값

import { prisma } from '@/lib/prisma'
import { submitInquiry } from '@/lib/inquiry/submit'
import { issueFormToken } from '@/lib/inquiry/spam'
import { DEFAULT_INQUIRY_FIELDS } from '@/lib/validations/inquiry'

const CONCURRENCY = 20
const IP_LIMIT_10MIN = 3

describe('문의 동시 제출', () => {
  let spaceId: string
  let formId: string
  let formUuid: string

  beforeAll(async () => {
    const space = await prisma.space.create({ data: { name: 'inquiry-concurrency-e2e' } })
    spaceId = space.id
    await prisma.deckApp.upsert({
      where: { id: 'inquiry' },
      create: { id: 'inquiry', name: '문의 관리', isActive: true },
      update: {},
    })
    await prisma.deckInstance.create({ data: { spaceId, deckAppId: 'inquiry', isActive: true } })
    const form = await prisma.inquiryForm.create({
      data: { spaceId, name: 'e2e', fields: DEFAULT_INQUIRY_FIELDS },
    })
    formId = form.id
    formUuid = form.uuid
  })

  afterAll(async () => {
    // Space 삭제 → 폼·문의·메시지 cascade
    await prisma.space.delete({ where: { id: spaceId } })
    await prisma.$disconnect()
  })

  it(`같은 IP 가 ${CONCURRENCY}건을 동시에 보내도 ${IP_LIMIT_10MIN}건만 저장된다`, async () => {
    const headers = new Headers({ 'x-vercel-forwarded-for': '203.0.113.77' })
    const results = await Promise.all(
      Array.from({ length: CONCURRENCY }, (_, i) =>
        submitInquiry({
          formUuid,
          headers,
          input: {
            name: `고객${i}`,
            email: `c${i}@example.com`,
            body: `동시 제출 ${i}`,
            consent: true,
            token: issueFormToken(formUuid, Date.now() - 5_000),
          },
        })
      )
    )

    const saved = results.filter((r) => r.ok).length
    const limited = results.filter((r) => !r.ok && r.reason === 'RATE_LIMITED').length
    expect(saved).toBe(IP_LIMIT_10MIN)
    expect(limited).toBe(CONCURRENCY - IP_LIMIT_10MIN)
    expect(await prisma.inquiryConversation.count({ where: { formId } })).toBe(IP_LIMIT_10MIN)
    expect(await prisma.inquiryMessage.count({ where: { conversation: { formId } } })).toBe(
      IP_LIMIT_10MIN
    )
  })
})
