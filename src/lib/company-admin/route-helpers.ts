import type { NextRequest } from 'next/server'
import { errorResponse, resolveDeckContext } from '@/lib/api-helpers'
import { COMPANY_ADMIN_DECK_ID } from '@/lib/deck-routes'
import { assertCompanyAdminWritable } from './writes'

/** 쓰기 라우트 공통: 중단 스위치(503) → 구성원·deck·만료 확인. */
export async function resolveCompanyWrite() {
  const disabled = assertCompanyAdminWritable()
  if (disabled) return { error: disabled }
  return resolveDeckContext(COMPANY_ADMIN_DECK_ID, { write: true })
}

export async function readJson(req: NextRequest): Promise<unknown> {
  try {
    return await req.json()
  } catch {
    return undefined
  }
}

export const notFound = () => errorResponse('서류를 찾을 수 없습니다', 404)
export const forbidden = () => errorResponse('민감 서류는 OWNER·ADMIN만 다룰 수 있습니다', 403)
