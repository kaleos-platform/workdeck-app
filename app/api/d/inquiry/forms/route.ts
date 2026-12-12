import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { toAdminFormView } from '@/lib/inquiry/identity'
import { kstDay } from '@/lib/inquiry/chat-stats'
import { createInquiryFormSchema, DEFAULT_INQUIRY_FIELDS } from '@/lib/validations/inquiry'

// 폼 목록 — ADMIN 이상(폼 관리 화면 전용)
export async function GET() {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied

  const forms = await prisma.inquiryForm.findMany({
    where: { spaceId: resolved.space.id },
    orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
    include: { brand: { select: { id: true, name: true } } },
  })
  // 최근 30일 접수 수(스팸 의심 제외)
  const recent = await prisma.inquiryConversation.groupBy({
    by: ['formId'],
    where: {
      spaceId: resolved.space.id,
      createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
      status: { not: 'SPAM_SUSPECTED' },
    },
    _count: { _all: true },
  })
  const recentByForm = new Map(recent.map((r) => [r.formId, r._count._all]))
  // 대화 위젯 익명 집계 최근 30 KST 일(조작될 수 있는 값). 대화 꺼짐·집계 행 없음 → null
  const chatSums = await prisma.inquiryChatDailyStat.groupBy({
    by: ['formId'],
    where: {
      spaceId: resolved.space.id,
      day: { gte: new Date(kstDay(new Date()).getTime() - 29 * 24 * 60 * 60 * 1000) },
    },
    _sum: { faqAnswered: true, resolved: true, intakeStarted: true, submitted: true },
  })
  const chatByForm = new Map(chatSums.map((r) => [r.formId, r._sum]))
  return NextResponse.json({
    forms: forms.map((f) => {
      const s = chatByForm.get(f.id)
      const chatOn = (f.fields as { chat?: { enabled?: boolean } } | null)?.chat?.enabled === true
      return {
        ...toAdminFormView(f),
        recent30: recentByForm.get(f.id) ?? 0,
        chat30:
          chatOn && s
            ? {
                faqAnswered: s.faqAnswered ?? 0,
                resolved: s.resolved ?? 0,
                intakeStarted: s.intakeStarted ?? 0,
                submitted: s.submitted ?? 0,
              }
            : null,
      }
    }),
  })
}

// 폼 생성 — ADMIN 이상
export async function POST(req: NextRequest) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = createInquiryFormSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }

  if (parsed.data.brandId) {
    const brand = await prisma.brand.findFirst({
      where: { id: parsed.data.brandId, spaceId: resolved.space.id },
      select: { id: true },
    })
    if (!brand) return errorResponse('브랜드를 찾을 수 없습니다', 404)
  }

  const form = await prisma.inquiryForm.create({
    data: {
      spaceId: resolved.space.id,
      brandId: parsed.data.brandId ?? null,
      name: parsed.data.name,
      fields: parsed.data.fields ?? DEFAULT_INQUIRY_FIELDS,
    },
  })
  return NextResponse.json({ form: toAdminFormView(form) }, { status: 201 })
}
