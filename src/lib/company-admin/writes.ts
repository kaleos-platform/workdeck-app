import { errorResponse } from '@/lib/api-helpers'

// 롤백 R1 스위치 — 켜면 회사 관리의 모든 쓰기 API 가 503.
export function assertCompanyAdminWritable() {
  return process.env.COMPANY_ADMIN_WRITES_DISABLED === '1'
    ? errorResponse('회사 관리 저장이 잠시 중단되었습니다', 503)
    : null
}
