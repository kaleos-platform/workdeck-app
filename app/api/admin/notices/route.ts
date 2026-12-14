import { NextResponse } from 'next/server'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { createNoticeSchema } from '@/lib/validations/admin-notices'

// GET /api/admin/notices — 공지 목록(최신 시작순)
export async function GET() {
  const auth = await requireAdminPermission('NOTICES')
  if (!auth.ok) return auth.response
  const notices = await prisma.serviceNotice.findMany({
    orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    take: 200,
  })
  return NextResponse.json({ notices })
}

// POST /api/admin/notices — 공지 생성
export async function POST(request: Request) {
  const auth = await requireAdminPermission('NOTICES')
  if (!auth.ok) return auth.response

  const parsed = createNoticeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return errorResponse('요청 값이 올바르지 않습니다', 422, { issues: parsed.error.issues })
  const d = parsed.data

  const notice = await prisma.$transaction(async (tx) => {
    const created = await tx.serviceNotice.create({
      data: {
        level: d.level,
        message: d.message,
        linkUrl: d.linkUrl ?? null,
        startsAt: d.startsAt ? new Date(d.startsAt) : undefined,
        endsAt: d.endsAt ? new Date(d.endsAt) : null,
        active: d.active ?? true,
        createdById: auth.user.id,
        updatedById: auth.user.id,
      },
    })
    await writeAuditLog(
      auth.user.id,
      'notice.create',
      'serviceNotice',
      created.id,
      { level: d.level, message: d.message },
      tx
    )
    return created
  })
  return NextResponse.json(notice, { status: 201 })
}
