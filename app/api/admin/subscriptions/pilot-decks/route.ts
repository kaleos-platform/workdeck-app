import { after, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminPermission } from '@/lib/admin/auth'
import { enablePilotDeck, PilotDeckError } from '@/lib/spaces/enable-pilot-deck'
import { checkCredentialHealthFor } from '@/lib/agent/integrations/credential-health'
import { PROVIDER } from '@/lib/agent/integrations/naver-searchad'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'

export const maxDuration = 120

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
    const result = await enablePilotDeck(auth.user.id, parsed.data)
    const { spaceId, deckAppId } = parsed.data
    if (deckAppId === NAVER_ADS_DECK_ID) {
      after(() =>
        checkCredentialHealthFor(spaceId, PROVIDER).then(
          () => undefined,
          (e) =>
            console.error(
              '[naver-ads] 켜기 직후 연결 점검 실패',
              spaceId,
              e instanceof Error ? e.name : typeof e
            )
        )
      )
    }
    return NextResponse.json(result)
  } catch (error) {
    const known = error instanceof PilotDeckError
    return NextResponse.json(
      { message: known ? error.message : '시범 업무를 켜지 못했습니다' },
      { status: known ? error.status : 500 }
    )
  }
}
