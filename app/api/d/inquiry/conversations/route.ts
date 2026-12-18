import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { z } from 'zod'
import { INQUIRY_OPEN_STATUSES } from '@/lib/validations/inquiry'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import type { Prisma } from '@/generated/prisma/client'

const querySchema = z.object({
  status: z
    .enum([
      'SPAM_SUSPECTED',
      'NEEDS_REPLY',
      'DRAFT_READY',
      'ON_HOLD',
      'REPLIED',
      'RESOLVED_NO_REPLY',
      'OPEN', // 진행 중 묶음
      'ALL', // 스팸 제외 전체
    ])
    .optional(),
  formId: z.string().max(64).optional(),
  brandId: z.string().max(64).optional(),
  // 분류 키. '__none__' 은 미분류(category null)
  category: z.string().max(100).optional(),
  // 본문·회사명 검색 (연락처 이름·이메일은 암호화되어 검색하지 않는다)
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
})

// 문의함 목록 — MEMBER 이상. 연락처는 이름만 서버에서 복호화해 싣는다(이메일·전화는 상세에서만).
export async function GET(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
  if (!parsed.success) return errorResponse('invalid query', 400)
  const { status, formId, brandId, category, q, page, pageSize } = parsed.data

  // 상태 탭 건수는 상태를 뺀 같은 필터로 센다
  const baseWhere: Prisma.InquiryConversationWhereInput = {
    spaceId: resolved.space.id,
    ...(formId ? { formId } : {}),
    ...(brandId ? { brandId } : {}),
    ...(category ? { category: category === '__none__' ? null : category } : {}),
    ...(q
      ? {
          messages: {
            some: {
              OR: [
                { bodyText: { contains: q, mode: 'insensitive' } },
                // string_contains 는 대소문자를 구분한다(본문 검색과 달리) — 회사명은 입력 그대로만 맞는다
                { aiMeta: { path: ['company'], string_contains: q } },
              ],
            },
          },
        }
      : {}),
  }
  const statusWhere: Prisma.InquiryConversationWhereInput['status'] | undefined =
    status === 'OPEN'
      ? { in: [...INQUIRY_OPEN_STATUSES] }
      : status === 'ALL'
        ? { not: 'SPAM_SUSPECTED' }
        : status
  const where = { ...baseWhere, ...(statusWhere ? { status: statusWhere } : {}) }
  const [statusGroups, categoryGroups] = await Promise.all([
    prisma.inquiryConversation.groupBy({
      by: ['status'],
      where: baseWhere,
      _count: { _all: true },
    }),
    prisma.inquiryConversation.groupBy({
      by: ['category'],
      where: { spaceId: resolved.space.id, category: { not: null } },
    }),
  ])
  const [total, rows] = await Promise.all([
    prisma.inquiryConversation.count({ where }),
    prisma.inquiryConversation.findMany({
      where,
      // 진행 중은 오래 기다린 문의가 먼저
      orderBy:
        status === 'OPEN'
          ? [{ createdAt: 'asc' }, { id: 'asc' }]
          : [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        status: true,
        category: true,
        summary: true,
        source: true,
        identityVerifiedAt: true,
        requesterSpaceId: true,
        rawPurgedAt: true,
        spamReason: true,
        holdReason: true,
        contactNameEnc: true,
        contactNameIv: true,
        triageState: true,
        createdAt: true,
        repliedAt: true,
        form: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
        messages: {
          where: { direction: 'INBOUND' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { bodyText: true, aiMeta: true },
        },
      },
    }),
  ])

  // 초안 만료 배지 — 대기 중 문의의 최신 초안 action 을 두 번의 일괄 조회로 가져온다(N+1 없음)
  const waitingIds = rows
    .filter((r) => r.status === 'NEEDS_REPLY' || r.status === 'DRAFT_READY')
    .map((r) => r.id)
  const draftRows = waitingIds.length
    ? await prisma.inquiryMessage.findMany({
        where: {
          conversationId: { in: waitingIds },
          direction: 'OUTBOUND_DRAFT',
          pendingActionId: { not: null },
        },
        orderBy: { createdAt: 'desc' },
        select: { conversationId: true, pendingActionId: true },
      })
    : []
  const latestActionOf = new Map<string, string>()
  for (const d of draftRows) {
    if (!latestActionOf.has(d.conversationId))
      latestActionOf.set(d.conversationId, d.pendingActionId!)
  }
  const actions = latestActionOf.size
    ? await prisma.agentPendingAction.findMany({
        where: { id: { in: [...latestActionOf.values()] } },
        select: { id: true, status: true, expiresAt: true },
      })
    : []
  const nowDate = new Date()
  const expiredActions = new Set(
    actions
      .filter((a) => a.status === 'EXPIRED' || (a.status === 'PENDING' && a.expiresAt < nowDate))
      .map((a) => a.id)
  )

  const conversations = rows.map(
    ({
      messages,
      contactNameEnc,
      contactNameIv,
      identityVerifiedAt,
      requesterSpaceId,
      rawPurgedAt,
      ...rest
    }) => {
      const meta = messages[0]?.aiMeta
      const company =
        meta && typeof meta === 'object' && !Array.isArray(meta) && typeof meta.company === 'string'
          ? meta.company
          : null
      // 이름은 이 페이지 행만 서버에서 복호화한다(암호문·IV 는 응답에 싣지 않는다)
      const { name } = decryptInquiryContact({
        contactNameEnc,
        contactNameIv,
        contactEmailEnc: null,
        contactEmailIv: null,
        contactPhoneEnc: null,
        contactPhoneIv: null,
      })
      const draftExpired = expiredActions.has(latestActionOf.get(rest.id) ?? '')
      return {
        ...rest,
        name,
        preview: messages[0]?.bodyText.slice(0, 120) ?? null,
        company,
        draftExpired,
        customerVia: rawPurgedAt
          ? null
          : requesterSpaceId
            ? 'agent'
            : identityVerifiedAt
              ? 'signed'
              : null,
      }
    }
  )
  const counts: Record<string, number> = Object.fromEntries(
    statusGroups.map((g) => [g.status, g._count._all])
  )
  counts.OPEN = INQUIRY_OPEN_STATUSES.reduce((n, s) => n + (counts[s] ?? 0), 0)
  counts.ALL = statusGroups.reduce(
    (n, g) => n + (g.status === 'SPAM_SUSPECTED' ? 0 : g._count._all),
    0
  )
  const categories = categoryGroups.flatMap((g) => (g.category ? [g.category] : []))
  return NextResponse.json({ conversations, total, page, pageSize, counts, categories })
}
