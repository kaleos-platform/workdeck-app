/**
 * 답장 발송 성공 기록 — Gmail·워크덱 기본 발송·자동 확정(sweep)이 같이 쓴다.
 * 한 트랜잭션에서 대화 조건부 갱신이 1건일 때만 메시지를 OUTBOUND_SENT 로 바꾼다.
 * 0건이면(sweep 이 UNKNOWN 으로 바꾼 뒤 이미 복구 처리됨) 메시지는 건드리지 않고 접수 id 만 aiMeta 에 남긴다.
 */
import { prisma } from '@/lib/prisma'
import type { ReplyMailContext } from '@/lib/inquiry/reply-mail'

export async function recordReplySent(input: {
  spaceId: string
  conversationId: string
  messageId: string
  actionId: string
  replyCycle: number
  sentMessageId: string
  mail?: ReplyMailContext
  via?: 'workdeck'
}) {
  const done = new Date()
  await prisma.$transaction(async (tx) => {
    const gateRow = await tx.inquiryConversation.updateMany({
      where: {
        id: input.conversationId,
        spaceId: input.spaceId,
        sendLockActionId: input.actionId,
        replyCycle: input.replyCycle,
        sendState: { in: ['SENDING', 'UNKNOWN'] },
      },
      data: {
        sendState: 'SENT',
        status: 'REPLIED',
        repliedAt: done,
        closedAt: done,
        lastHandledAt: done,
        holdReason: null,
        heldAt: null,
      },
    })
    const cur = await tx.inquiryMessage.findUnique({
      where: { id: input.messageId },
      select: { aiMeta: true },
    })
    // 실제로 나간 메일 모양(머리·하단) 스냅샷 — 본문은 bodyText 에 있어 그때의 html 을 다시 그릴 수 있다
    const meta = {
      ...((cur?.aiMeta as Record<string, unknown> | null) ?? {}),
      ...(input.mail
        ? { sentMail: { v: 1, ...(input.via ? { via: input.via } : {}), ...input.mail } }
        : {}),
    }
    if (gateRow.count === 1) {
      await tx.inquiryMessage.update({
        where: { id: input.messageId },
        data: {
          direction: 'OUTBOUND_SENT',
          sentMessageId: input.sentMessageId,
          ...(input.mail ? { aiMeta: meta } : {}),
        },
      })
      return
    }
    await tx.inquiryMessage.update({
      where: { id: input.messageId },
      data: { aiMeta: { ...meta, lateSentMessageId: input.sentMessageId } },
    })
  })
}
