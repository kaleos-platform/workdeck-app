import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { workdeckFromAddress } from '@/lib/inquiry/workdeck-config'
import { decryptInquiryContact, decryptInquiryCustomerContext } from '@/lib/inquiry/pii'
import {
  loadBrandSetting,
  loadReplyMailContext,
  resolveReplySender,
} from '@/lib/inquiry/brand-setting'
import { maskEmail } from '@/lib/inquiry/notify'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { setCategory, setInternalMemo } from '@/lib/inquiry/conversation-ops'
import {
  deleteConversationNow,
  normalizeRetentionMonths,
  rawRetentionDeadline,
} from '@/lib/inquiry/retention'
import { computeRequiresWebReview, missingInfoOf } from '@/lib/inquiry/reply-rules'
import { updateConversationSchema } from '@/lib/validations/inquiry'

type Params = { params: Promise<{ id: string }> }

// 분류·내부 메모 변경 — MEMBER 이상, 활성 분류만
export async function PATCH(req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const { id } = await params
  const parsed = updateConversationSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('입력값을 확인해 주세요', 400)
  const { category, internalMemo } = parsed.data
  if (category !== undefined) {
    const r = await setCategory(resolved.space.id, id, category)
    if (!r.ok) return errorResponse(r.message, r.status)
  }
  if (internalMemo !== undefined) {
    const r = await setInternalMemo(
      resolved.space.id,
      id,
      internalMemo.trim() === '' ? null : internalMemo
    )
    if (!r.ok) return errorResponse(r.message, r.status)
  }
  return NextResponse.json({ ok: true })
}

// 고객 삭제 요청 — ADMIN 이상. 구독 쓰기 게이트(write 옵션)는 일부러 걸지 않는다(만료 Space 도 삭제 가능).
export async function DELETE(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { id } = await params
  const r = await deleteConversationNow(resolved.space.id, id)
  if (!r.ok) {
    if (r.reason === 'not_found') return errorResponse('문의를 찾을 수 없습니다', 404)
    if (r.reason === 'sending')
      return errorResponse('발송 중입니다. 잠시 뒤 다시 시도해 주세요', 409)
    return errorResponse('문의 상태가 바뀌었습니다. 다시 시도해 주세요', 409)
  }
  return NextResponse.json({ ok: true, slackRemaining: r.slackRemaining })
}

// 문의 상세 — MEMBER 이상. 연락처는 서버에서만 복호화하고 해시·암호문은 응답에서 뺀다.
export async function GET(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const { id } = await params

  const row = await prisma.inquiryConversation.findFirst({
    where: { id, spaceId: resolved.space.id },
    select: {
      // 응답에 싣는 컬럼(허용 목록)
      id: true,
      status: true,
      resolvedNote: true,
      holdReason: true,
      heldAt: true,
      internalMemo: true,
      category: true,
      summary: true,
      source: true,
      spamReason: true,
      consentAt: true,
      lastHandledAt: true,
      rawPurgedAt: true,
      triageState: true,
      sendState: true,
      sendAttemptAt: true,
      sendLockActionId: true,
      createdAt: true,
      repliedAt: true,
      form: { select: { id: true, name: true } },
      brand: { select: { id: true, name: true } },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          direction: true,
          channel: true,
          bodyText: true,
          aiMeta: true,
          pendingActionId: true,
          createdAt: true,
        },
      },
      // 복호화·재문의 조회용 — 응답에는 싣지 않는다
      brandId: true,
      contactNameEnc: true,
      contactNameIv: true,
      contactEmailEnc: true,
      contactEmailIv: true,
      contactPhoneEnc: true,
      contactPhoneIv: true,
      contactEmailHash: true,
      identityVerifiedAt: true,
      requesterSpaceId: true,
      customerKeyHash: true,
      customerContextEnc: true,
      customerContextIv: true,
    },
  })
  if (!row) return errorResponse('문의를 찾을 수 없습니다', 404)

  const contact = decryptInquiryContact(row)
  const customerContext = decryptInquiryCustomerContext(row)
  const customer = customerContext
    ? {
        ...customerContext,
        verified: !!row.identityVerifiedAt,
        via: row.requesterSpaceId ? 'agent' : row.identityVerifiedAt ? 'signed' : null,
        previousCount: row.customerKeyHash
          ? await prisma.inquiryConversation.count({
              where: {
                spaceId: resolved.space.id,
                customerKeyHash: row.customerKeyHash,
                createdAt: { lt: row.createdAt },
              },
            })
          : 0,
      }
    : null

  // 재문의 — 같은 브랜드(null 은 null 끼리)·같은 이메일 해시의 이전 문의
  const previous = row.contactEmailHash
    ? await prisma.inquiryConversation.findMany({
        where: {
          spaceId: resolved.space.id,
          brandId: row.brandId,
          contactEmailHash: row.contactEmailHash,
          id: { not: row.id },
          createdAt: { lt: row.createdAt },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { id: true, status: true, category: true, createdAt: true },
      })
    : []

  // 최신 답장 초안과 그 승인 action 상태(만료는 lazy expire 전이라도 expiresAt 으로 판정)
  const draft = [...row.messages].reverse().find((m) => m.direction === 'OUTBOUND_DRAFT')
  const action = draft?.pendingActionId
    ? await prisma.agentPendingAction.findUnique({
        where: { id: draft.pendingActionId },
        select: { status: true, error: true, expiresAt: true, payload: true },
      })
    : null
  const missingInfo = draft ? missingInfoOf(draft.aiMeta) : []
  const draftMeta = (draft?.aiMeta ?? {}) as { confidence?: unknown; priorRefs?: unknown }
  const latestDraft = draft
    ? {
        id: draft.id,
        bodyText: draft.bodyText,
        missingInfo,
        confidence: typeof draftMeta.confidence === 'number' ? draftMeta.confidence : null,
        priorRefsCount: Array.isArray(draftMeta.priorRefs) ? draftMeta.priorRefs.length : 0,
        createdAt: draft.createdAt,
        action: action
          ? {
              status:
                action.status === 'PENDING' && action.expiresAt < new Date()
                  ? 'EXPIRED'
                  : action.status,
              error: action.error,
            }
          : null,
      }
    : null
  // 웹 발송이 실제로 쓰는 메일함 — 지금 응대 설정으로 결정되는 값
  const sender = await resolveReplySender(resolved.space.id, row.brandId)
  const replyMailboxId = sender.kind === 'gmail' ? sender.mailboxId : null
  // 발신 메일함 — 승인 요청에 묶인 값, 없으면(초안만 있거나 요청 전) 현재 설정 값
  const boundMailboxId = (action?.payload as { mailboxId?: unknown } | null)?.mailboxId
  // 승인 요청이 있으면 실행과 같은 규칙(키 없음 = null = 미연결)으로 표시한다
  const mailboxId = action
    ? typeof boundMailboxId === 'string'
      ? boundMailboxId
      : null
    : replyMailboxId
  const findMailbox = (id: string | null) =>
    id
      ? prisma.inquiryMailbox.findFirst({
          where: { id, spaceId: resolved.space.id },
          select: { emailAddress: true, sendAsAddress: true, status: true },
        })
      : null
  const senderMailbox = await findMailbox(mailboxId)
  const replyMailbox =
    replyMailboxId === mailboxId ? senderMailbox : await findMailbox(replyMailboxId)
  const { categories, rawRetentionMonths } = await getInquirySettings(resolved.space.id)
  // AI 초안이 없을 때 시작 문구 — 응대 지식(knowledgeMd)은 내보내지 않는다
  const brandSetting = await loadBrandSetting(resolved.space.id, row.brandId)
  // 「메일 미리보기」용 — 지금 설정으로 발송될 머리·하단(본문은 화면이 편집 중인 값을 넣는다)
  const mailPreview = await loadReplyMailContext(resolved.space.id, row.brandId)
  const fromAddress = workdeckFromAddress(resolved.space.id)
  // 워크덱 기본 발송 — 웹 발송은 지금 설정으로 새 승인 요청을 만들어 실행하므로 현재 설정 기준. 회신 주소가 없으면 화면이 발송 버튼을 끈다
  // 결과 불명 화면용 — 잠긴 action 의 워크덱 기본 발송 기록 상태(Gmail 이면 null)
  const lockedDelivery =
    row.sendState === 'UNKNOWN' && row.sendLockActionId
      ? await prisma.inquiryReplyDelivery.findFirst({
          where: {
            spaceId: resolved.space.id,
            message: { conversationId: row.id, pendingActionId: row.sendLockActionId },
          },
          select: { status: true },
        })
      : null
  // 보낸 답장의 워크덱 기본 발송 전달 상태(DELIVERED·BOUNCED 등) — 기록이 없으면(Gmail 발송) delivery 없음
  const sentIds = row.messages.filter((m) => m.direction === 'OUTBOUND_SENT').map((m) => m.id)
  const deliveries = sentIds.length
    ? await prisma.inquiryReplyDelivery.findMany({
        where: { spaceId: resolved.space.id, messageId: { in: sentIds } },
        select: { messageId: true, status: true },
      })
    : []
  const deliveryOf = new Map(deliveries.map((d) => [d.messageId, { status: d.status }]))
  const workdeckSender =
    sender.kind === 'workdeck'
      ? {
          fromAddress: fromAddress ?? null,
          replyTo: mailPreview.identity.contactEmail,
          available: !!fromAddress,
        }
      : null

  const conversation = {
    id: row.id,
    status: row.status,
    resolvedNote: row.resolvedNote,
    holdReason: row.holdReason ?? null,
    heldAt: row.heldAt ?? null,
    internalMemo: row.internalMemo ?? null,
    // 원문 보관 만료 예정일 — 보류해도 늘어나지 않는다(파기된 문의는 null)
    rawRetentionUntil: row.rawPurgedAt
      ? null
      : rawRetentionDeadline(row, normalizeRetentionMonths(rawRetentionMonths)),
    category: row.category,
    summary: row.summary,
    source: row.source,
    spamReason: row.spamReason,
    consentAt: row.consentAt,
    lastHandledAt: row.lastHandledAt,
    rawPurgedAt: row.rawPurgedAt,
    triageState: row.triageState,
    sendState: row.sendState,
    // 결과 불명 복구 화면용 — 화면이 이 actionId 를 그대로 되돌려 보낸다
    sendAttemptAt: row.sendAttemptAt,
    sendLockActionId: row.sendLockActionId,
    senderMailbox,
    replyMailbox,
    workdeckSender,
    workdeckDelivery: lockedDelivery ? { status: lockedDelivery.status } : null,
    createdAt: row.createdAt,
    repliedAt: row.repliedAt,
    form: row.form,
    brand: row.brand,
    messages: row.messages.map(({ pendingActionId: _omit, ...m }) => {
      const delivery = deliveryOf.get(m.id)
      return delivery ? { ...m, delivery } : m
    }),
    latestDraft,
    requiresWebReview: draft ? computeRequiresWebReview(draft.bodyText, missingInfo) : false,
    activeCategories: categories.filter((c) => c.active),
    replyTemplate: {
      templateMd: brandSetting?.replyTemplateMd ?? '',
      signatureMd: brandSetting?.signatureMd ?? '',
    },
    mailPreview,
    recipientMasked: maskEmail(contact.email),
  }
  return NextResponse.json({ conversation, contact, previous, customer })
}
