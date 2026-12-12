import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { resolveDeckContext, assertRole, errorResponse } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { encryptField } from '@/lib/crypto/field-crypto'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { generateIdentitySecret } from '@/lib/inquiry/identity'

type GuardForm = { id: string }
type Params = { params: Promise<{ id: string }> }

// 로그인 고객 확인 키 — ADMIN 이상, 같은 Space 폼만. 원문은 POST 응답에서만 내보낸다.
async function guard(
  id: string
): Promise<{ res: Response; form?: undefined } | { res?: undefined; form: GuardForm }> {
  const resolved = await resolveDeckContext(INQUIRY_DECK_ID, { write: true })
  if ('error' in resolved) return { res: resolved.error as Response }
  const denied = assertRole(resolved.role, 'ADMIN')
  if (denied) return { res: denied }
  const form = await prisma.inquiryForm.findFirst({
    where: { id, spaceId: resolved.space.id },
    select: { id: true },
  })
  if (!form) return { res: errorResponse('폼을 찾을 수 없습니다', 404) }
  return { form }
}

// 새 키 발급(다시 발급 포함 — 이전 키로 서명한 값은 바로 무효)
export async function POST(_req: NextRequest, { params }: Params) {
  const g = await guard((await params).id)
  if (g.res) return g.res
  const secret = generateIdentitySecret()
  const { encrypted, iv } = encryptField('space-secret', secret)
  await prisma.inquiryForm.update({
    where: { id: g.form.id },
    data: { identitySecretEnc: encrypted, identitySecretIv: iv },
  })
  return NextResponse.json({ secret })
}

// 키 삭제 — 확인 필수도 함께 해제
export async function DELETE(_req: NextRequest, { params }: Params) {
  const g = await guard((await params).id)
  if (g.res) return g.res
  await prisma.inquiryForm.update({
    where: { id: g.form.id },
    data: { identitySecretEnc: null, identitySecretIv: null, identityRequired: false },
  })
  return NextResponse.json({ success: true })
}

// 로그인 확인 필수 토글 — 키가 있고 대화창이 켜져 있어야 켤 수 있다
export async function PATCH(req: NextRequest, { params }: Params) {
  const g = await guard((await params).id)
  if (g.res) return g.res
  const parsed = z.object({ required: z.boolean() }).safeParse(await req.json().catch(() => null))
  if (!parsed.success) return errorResponse('invalid input', 400)
  if (parsed.data.required) {
    const { count } = await prisma.inquiryForm.updateMany({
      where: {
        id: g.form.id,
        identitySecretEnc: { not: null },
        identitySecretIv: { not: null },
        fields: { path: ['chat', 'enabled'], equals: true },
      },
      data: { identityRequired: true },
    })
    if (count === 0) return errorResponse('먼저 키를 발급하고 대화창을 켠 뒤 저장해 주세요', 400)
  } else {
    await prisma.inquiryForm.update({
      where: { id: g.form.id },
      data: { identityRequired: false },
    })
  }
  return NextResponse.json({ identityRequired: parsed.data.required })
}
