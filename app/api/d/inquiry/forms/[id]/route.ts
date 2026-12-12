import { NextRequest, NextResponse } from 'next/server'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { toAdminFormView } from '@/lib/inquiry/identity'
import { updateInquiryFormSchema } from '@/lib/validations/inquiry'

type Params = { params: Promise<{ id: string }> }

export async function GET(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID)
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { id } = await params

  const form = await prisma.inquiryForm.findFirst({
    where: { id, spaceId: resolved.space.id },
  })
  if (!form) return errorResponse('폼을 찾을 수 없습니다', 404)
  return NextResponse.json({ form: toAdminFormView(form) })
}

// 폼 수정(이름·브랜드·항목·활성) — ADMIN 이상
export async function PATCH(req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { id } = await params

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse('잘못된 요청 형식입니다', 400)
  }
  const parsed = updateInquiryFormSchema.safeParse(body)
  if (!parsed.success) {
    return errorResponse('invalid input', 400, { errors: parsed.error.flatten() })
  }

  const existing = await prisma.inquiryForm.findFirst({
    where: { id, spaceId: resolved.space.id },
    select: { id: true },
  })
  if (!existing) return errorResponse('폼을 찾을 수 없습니다', 404)

  if (parsed.data.brandId) {
    const brand = await prisma.brand.findFirst({
      where: { id: parsed.data.brandId, spaceId: resolved.space.id },
      select: { id: true },
    })
    if (!brand) return errorResponse('브랜드를 찾을 수 없습니다', 404)
  }

  if (parsed.data.fields && !parsed.data.fields.chat?.enabled) {
    // 필수 활성화와 대화창 비활성화가 겹쳐도 지원하지 않는 조합을 저장하지 않는다.
    const { count } = await prisma.inquiryForm.updateMany({
      where: { id, spaceId: resolved.space.id, identityRequired: false },
      data: parsed.data,
    })
    if (count === 0) return errorResponse('먼저 로그인 확인 필수를 해제해 주세요', 400)
    const form = await prisma.inquiryForm.findFirst({ where: { id, spaceId: resolved.space.id } })
    if (!form) return errorResponse('폼을 찾을 수 없습니다', 404)
    return NextResponse.json({ form: toAdminFormView(form) })
  }

  const form = await prisma.inquiryForm.update({ where: { id }, data: parsed.data })
  return NextResponse.json({ form: toAdminFormView(form) })
}

// 폼 비활성화 — 삭제하지 않는다(이미 접수된 문의 보존, 공개 주소는 404 로 막힘)
export async function DELETE(_req: NextRequest, { params }: Params) {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return resolved.error
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return denied
  const { id } = await params

  const { count } = await prisma.inquiryForm.updateMany({
    where: { id, spaceId: resolved.space.id },
    data: { isActive: false },
  })
  if (count === 0) return errorResponse('폼을 찾을 수 없습니다', 404)
  return NextResponse.json({ success: true })
}
