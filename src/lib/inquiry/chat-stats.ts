/** 대화형 위젯 일별 집계 — 실패해도 본 흐름을 막지 않는다. 질문·답변 원문은 다루지 않는다. */
import { prisma } from '@/lib/prisma'

const KST_MS = 9 * 60 * 60 * 1000

/** KST 달력 날짜를 UTC 자정 Date 로(@db.Date 용). UTC 15:00 부터 다음 날 */
export function kstDay(now: Date): Date {
  const t = new Date(now.getTime() + KST_MS)
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()))
}

export type ChatStatField = 'faqAnswered' | 'resolved' | 'intakeStarted' | 'submitted'

export async function incrementChatStat(args: {
  formId: string
  spaceId: string
  field: ChatStatField
  now?: Date
}): Promise<void> {
  try {
    const day = kstDay(args.now ?? new Date())
    await prisma.inquiryChatDailyStat.upsert({
      where: { formId_day: { formId: args.formId, day } },
      create: { formId: args.formId, spaceId: args.spaceId, day, [args.field]: 1 },
      update: { [args.field]: { increment: 1 } },
    })
  } catch (err) {
    console.error('[inquiry-chat-stats] 집계 실패', {
      reason: err instanceof Error ? err.name : 'unknown',
    })
  }
}
