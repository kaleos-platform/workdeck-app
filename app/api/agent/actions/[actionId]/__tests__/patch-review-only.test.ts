/** @jest-environment node */
// 전용 확인 화면(reviewUrl)이 있고 전문 확인이 필요한 액션은 /approvals 단건 PATCH 로 승인할 수 없다.
const actionRow = { current: {} as Record<string, unknown> }
jest.mock('@/hooks/use-user', () => ({ getUser: jest.fn(async () => ({ id: 'user-1' })) }))
jest.mock('@/lib/api-helpers', () => ({
  errorResponse: (message: string, status: number) =>
    new Response(JSON.stringify({ error: message }), { status }),
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { findUnique: jest.fn(async () => actionRow.current) },
    spaceMember: { findUnique: jest.fn(async () => ({ role: 'MEMBER' })) },
  },
}))
jest.mock('@/lib/agent/actions/execute', () => ({
  // 웹 확인을 인정받지 못하면 실제 구현처럼 BLOCKED
  approveAndExecute: jest.fn(async (_id: string, _u: string, opts: { webReviewed?: boolean }) =>
    opts.webReviewed
      ? { ok: true, status: 'EXECUTED', result: {} }
      : { ok: false, status: 'BLOCKED', message: '전문 확인이 필요한 액션입니다' }
  ),
  rejectAction: jest.fn(async () => ({ ok: false, status: 'REJECTED' })),
}))
jest.mock('@/lib/slack/sync-decision', () => ({ syncSlackDecision: jest.fn() }))

import { NextRequest } from 'next/server'
import { approveAndExecute, rejectAction } from '@/lib/agent/actions/execute'
import { PATCH } from '../route'

const call = (action: 'approve' | 'reject') =>
  PATCH(
    new NextRequest('http://x/api/agent/actions/act-1', {
      method: 'PATCH',
      body: JSON.stringify({ action }),
    }),
    { params: Promise.resolve({ actionId: 'act-1' }) }
  )

const inquiry = (requiresWebReview: boolean) => ({
  id: 'act-1',
  spaceId: 'sp-1',
  actionType: 'inquiry.reply.send',
  payload: {
    conversationId: 'c1',
    messageId: 'm1',
    replyCycle: 0,
    bodySha256: 'a'.repeat(64),
    recipientHash: 'h',
    requiresWebReview,
  },
})

beforeEach(() => jest.clearAllMocks())

it('requiresWebReview 인 문의 답장은 PATCH 승인을 거부한다(webReviewed 미인정)', async () => {
  actionRow.current = inquiry(true)
  const res = await call('approve')
  expect(approveAndExecute).toHaveBeenCalledWith('act-1', 'user-1', { webReviewed: false })
  expect(res.status).toBe(402)
})

it('requiresWebReview 가 아닌 문의 답장은 기존대로 승인된다', async () => {
  actionRow.current = inquiry(false)
  const res = await call('approve')
  expect(approveAndExecute).toHaveBeenCalledWith('act-1', 'user-1', { webReviewed: true })
  expect(res.status).toBe(200)
})

it('reviewUrl 이 없는 다른 액션은 기존대로 webReviewed 로 승인된다', async () => {
  actionRow.current = { id: 'act-1', spaceId: 'sp-1', actionType: 't', payload: {} }
  await call('approve')
  expect(approveAndExecute).toHaveBeenCalledWith('act-1', 'user-1', { webReviewed: true })
})

it('거절은 막지 않는다', async () => {
  actionRow.current = inquiry(true)
  await call('reject')
  expect(rejectAction).toHaveBeenCalled()
  expect(approveAndExecute).not.toHaveBeenCalled()
})
