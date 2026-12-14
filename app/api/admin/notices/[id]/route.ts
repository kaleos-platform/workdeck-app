import { NextResponse } from 'next/server'
import { requireAdminPermission, writeAuditLog } from '@/lib/admin/auth'
import { errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { updateNoticeSchema } from '@/lib/validations/admin-notices'

type Ctx = { params: Promise<{ id: string }> }

// PATCH /api/admin/notices/[id] — 수정·켜기/끄기
export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireAdminPermission('NOTICES')
  if (!auth.ok) return auth.response

  const { id } = await params
  const parsed = updateNoticeSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return errorResponse('요청 값이 올바르지 않습니다', 422, { issues: parsed.error.issues })
  const d = parsed.data

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.serviceNotice.findUnique({
      where: { id },
      select: { id: true, startsAt: true, endsAt: true },
    })
    if (!current) return 'NOT_FOUND' as const
    // 한쪽만 바꿀 때도 최종 시작·종료 순서를 지킨다
    const startsAt = d.startsAt ? new Date(d.startsAt) : current.startsAt
    const endsAt = d.endsAt === undefined ? current.endsAt : d.endsAt && new Date(d.endsAt)
    if (endsAt && endsAt <= startsAt) return 'RANGE' as const
    const updated = await tx.serviceNotice.update({
      where: { id },
      data: {
        level: d.level,
        message: d.message,
        linkUrl: d.linkUrl,
        startsAt: d.startsAt ? startsAt : undefined,
        endsAt: d.endsAt === undefined ? undefined : endsAt,
        active: d.active,
        updatedById: auth.user.id,
      },
    })
    await writeAuditLog(
      auth.user.id,
      'notice.update',
      'serviceNotice',
      id,
      { changed: Object.keys(d) },
      tx
    )
    return updated
  })
  if (result === 'NOT_FOUND') return errorResponse('공지를 찾을 수 없습니다', 404)
  if (result === 'RANGE') return errorResponse('종료 시각은 시작 시각보다 늦어야 합니다', 422)
  return NextResponse.json(result)
}

// DELETE /api/admin/notices/[id]
export async function DELETE(_request: Request, { params }: Ctx) {
  const auth = await requireAdminPermission('NOTICES')
  if (!auth.ok) return auth.response

  const { id } = await params
  const found = await prisma.$transaction(async (tx) => {
    const current = await tx.serviceNotice.findUnique({
      where: { id },
      select: { id: true, level: true, message: true },
    })
    if (!current) return false
    await tx.serviceNotice.delete({ where: { id } })
    await writeAuditLog(
      auth.user.id,
      'notice.delete',
      'serviceNotice',
      id,
      { level: current.level, message: current.message },
      tx
    )
    return true
  })
  if (!found) return errorResponse('공지를 찾을 수 없습니다', 404)
  return NextResponse.json({ ok: true })
}
