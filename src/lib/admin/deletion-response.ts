import { errorResponse } from '@/lib/api-helpers'
import type { DeletionBlock } from '@/lib/account/delete-user'

// 삭제 차단 사유 → 응답. 상세(blockingSpaces 등)는 화면이 그대로 보여준다.
export function blockedResponse(block: DeletionBlock) {
  const { reason, ...detail } = block
  switch (reason) {
    case 'NOT_FOUND':
      return errorResponse('사용자를 찾을 수 없습니다', 404)
    case 'OPERATOR':
      return errorResponse(
        '운영자 계정은 어드민에서 변경할 수 없습니다. scripts/grant-operator.mjs로 권한을 회수한 뒤 처리하세요.',
        400
      )
    case 'SOLE_OWNER':
      return errorResponse(
        '이 사용자가 유일한 소유자(OWNER)인 Space가 있어 삭제할 수 없습니다. 먼저 소유권을 이양하세요.',
        400,
        detail
      )
    case 'REORDER_PLAN':
      return errorResponse(
        '이 사용자가 다른 Space에 남긴 발주 계획이 있어 삭제할 수 없습니다. 해당 발주 계획을 먼저 정리하거나 다른 담당자로 이관하세요.',
        400,
        detail
      )
    case 'BILLING':
      return errorResponse(
        '결제가 처리 중이거나 유료 구독이 남아 있는 Space가 있어 삭제할 수 없습니다. 결제 확정·구독 종료 후 다시 시도하세요.',
        409,
        detail
      )
    case 'MEMBERSHIP_CHANGED':
      return errorResponse(
        '삭제 중 Space 멤버 구성이 바뀌었습니다. 새로고침 후 다시 시도하세요.',
        409
      )
    case 'FK':
      return errorResponse(
        '알려지지 않은 참조 제약(FK)에 걸려 삭제할 수 없습니다. 해당 데이터를 먼저 정리하세요.',
        409,
        { prismaCode: 'P2003', ...detail }
      )
  }
}
