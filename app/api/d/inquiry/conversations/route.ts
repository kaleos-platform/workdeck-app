import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { z } from 'zod'

const querySchema = z.object({
  status: z
    .enum(['SPAM_SUSPECTED', 'NEEDS_REPLY', 'DRAFT_READY', 'REPLIED', 'RESOLVED_NO_REPLY'])
    .optional(),
  formId: z.string().max(64).optional(),
  brandId: z.string().max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
})

// 문의함 목록 — MEMBER 이상. 연락처는 목록에 싣지 않는다(상세에서만 복호화).
export async function GET(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error

  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
  if (!parsed.success) return errorResponse('invalid query', 400)
  const { status, formId, brandId, page, pageSize } = parsed.data

  const where = {
    spaceId: resolved.space.id,
    ...(status ? { status } : {}),
    ...(formId ? { formId } : {}),
    ...(brandId ? { brandId } : {}),
  }
  const [total, rows] = await Promise.all([
    prisma.inquiryConversation.count({ where }),
    prisma.inquiryConversation.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        status: true,
        category: true,
        summary: true,
        source: true,
        spamReason: true,
        triageState: true,
        createdAt: true,
        repliedAt: true,
        form: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
        messages: {
          where: { direction: 'INBOUND' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { bodyText: true },
        },
      },
    }),
  ])

  const conversations = rows.map(({ messages, ...rest }) => ({
    ...rest,
    preview: messages[0]?.bodyText.slice(0, 120) ?? null,
  }))
  return NextResponse.json({ conversations, total, page, pageSize })
}
