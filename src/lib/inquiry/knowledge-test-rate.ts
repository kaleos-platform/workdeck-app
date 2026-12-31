/**
 * 응대 지식 답변 테스트 요청 제한 — AI 호출 **전에** 예약한다.
 * ToolAuditLog 한 행이 계수 단위(질문·초안 글 없음). 호출이 실패·시간 초과해도 행이 남아 한도에 잡힌다.
 */
import { prisma } from '@/lib/prisma'
import { formatDateToYmdKst, parseYmdDateKst } from '@/lib/date-range'

export const KNOWLEDGE_TEST_TOOL = 'inquiry:knowledge-test'
export const KNOWLEDGE_TEST_USER_PER_MINUTE = 10
export const KNOWLEDGE_TEST_SPACE_PER_DAY = 200

export type KnowledgeTestReservation = 'ok' | 'rate_limited_minute' | 'rate_limited_day'

export async function reserveKnowledgeTest(
  spaceId: string,
  userId: string,
  now = new Date()
): Promise<KnowledgeTestReservation> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-knowledge-test:${spaceId}`}))`
    const where = { spaceId, tool: KNOWLEDGE_TEST_TOOL }
    const minute = await tx.toolAuditLog.count({
      where: { ...where, actorId: userId, createdAt: { gte: new Date(now.getTime() - 60_000) } },
    })
    if (minute >= KNOWLEDGE_TEST_USER_PER_MINUTE) return 'rate_limited_minute'
    const dayStart = parseYmdDateKst(formatDateToYmdKst(now))!
    const day = await tx.toolAuditLog.count({
      where: { ...where, createdAt: { gte: dayStart } },
    })
    if (day >= KNOWLEDGE_TEST_SPACE_PER_DAY) return 'rate_limited_day'
    // startToolAudit 은 전역 prisma 로 써서 잠금 트랜잭션 밖이 된다
    await tx.toolAuditLog.create({
      data: {
        ...where,
        workId: 'inquiry',
        actorType: 'user',
        actorId: userId,
        requesterUserId: userId,
        argsSummary: '',
        outcome: 'started',
        decryptedCredentialIds: [],
        createdAt: now,
      },
    })
    return 'ok'
  })
}
