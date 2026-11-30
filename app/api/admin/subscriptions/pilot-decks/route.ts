import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminPermission } from '@/lib/admin/auth'
import { enablePilotDeck, PilotDeckError } from '@/lib/spaces/enable-pilot-deck'

const bodySchema = z.object({
  spaceId: z.string().min(1),
  deckAppId: z.string().min(1),
  note: z.string().trim().min(1).max(200),
})

export async function POST(request: Request) {
  const auth = await requireAdminPermission('SUBSCRIPTIONS')
  if (!auth.ok) return auth.response
  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return NextResponse.json(
      { message: 'Space·업무와 사유(200자 이내)를 확인해 주세요' },
      { status: 400 }
    )
  try {
    return NextResponse.json(await enablePilotDeck(auth.user.id, parsed.data))
  } catch (error) {
    const known = error instanceof PilotDeckError
    return NextResponse.json(
      { message: known ? error.message : '시범 업무를 켜지 못했습니다' },
      { status: known ? error.status : 500 }
    )
  }
}
