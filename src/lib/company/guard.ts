import { NextRequest } from 'next/server'
import { errorResponse } from '@/lib/api-helpers'
import { getAppOrigin } from '@/lib/domain'
import { requireSpaceAdmin } from '@/lib/agent/identity/space-admin'

/**
 * 회사·브랜드 쓰기 공통 관문 — Origin 확인 후 경로 Space 의 ADMIN 이상만 통과.
 * MFA(aal2)는 걸지 않는다: 자격증명·승인 정책이 아니라 표시용 정보라서
 * (같은 Space 설정 중 requireAal2 를 쓰는 곳은 비밀값·승인 한도·발신 주소다).
 */
export async function requireCompanyWrite(req: NextRequest, spaceId: string) {
  if (req.headers.get('origin') !== getAppOrigin()) {
    return { error: errorResponse('잘못된 요청입니다', 403) }
  }
  return requireSpaceAdmin(spaceId)
}
