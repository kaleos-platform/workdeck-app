import { NextResponse } from 'next/server'
import { getUser } from '@/hooks/use-user'
import { errorResponse } from '@/lib/api-helpers'
import { getActiveServiceNotice } from '@/lib/service-notice'

// GET /api/service-notice — 로그인 사용자용 현재 안내 공지(없으면 null). 배너 폴링용이라 캐시하지 않는다.
export async function GET() {
  if (!(await getUser())) return errorResponse('인증이 필요합니다', 401)
  const notice = await getActiveServiceNotice()
  return NextResponse.json({ notice }, { headers: { 'Cache-Control': 'no-store' } })
}
