/** @jest-environment node */
// 승인 경계 — 쿠키 세션 없이 Authorization: Bearer(OAuth MCP 토큰)만 보낸 승인 요청은 인증 실패다.
// getUser 는 모의하지 않는다: 쿠키 기반 Supabase 클라이언트가 세션을 못 찾으면(bearer 는 읽지 않는다) 401 이어야 한다.
const mockGetUser = jest.fn(async () => ({ data: { user: null } }))
jest.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: () => mockGetUser() } }),
}))
jest.mock('@/lib/account/withdrawn', () => ({ isUserWithdrawn: jest.fn(async () => false) }))
jest.mock('@/lib/prisma', () => ({
  prisma: { agentPendingAction: { findUnique: jest.fn(), updateMany: jest.fn() } },
}))
jest.mock('@/lib/agent/actions/execute', () => ({
  approveAndExecute: jest.fn(),
  rejectAction: jest.fn(),
}))
jest.mock('@/lib/slack/sync-decision', () => ({ syncSlackDecision: jest.fn() }))

import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { approveAndExecute, rejectAction } from '@/lib/agent/actions/execute'
import { PATCH } from '../[actionId]/route'
import { POST as BULK } from '../bulk/route'

const headers = { authorization: 'Bearer oauth-mcp-token', 'content-type': 'application/json' }

afterEach(() => {
  // 제안은 PENDING 그대로 — 어떤 쓰기도, 승인·거부 호출도 없었다.
  expect(approveAndExecute).not.toHaveBeenCalled()
  expect(rejectAction).not.toHaveBeenCalled()
  expect(prisma.agentPendingAction.updateMany).not.toHaveBeenCalled()
})

it.each(['approve', 'reject'])('단건 %s: bearer 만 보내면 401', async (action) => {
  const res = await PATCH(
    new NextRequest('http://x/api/agent/actions/a1', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ action }),
    }),
    { params: Promise.resolve({ actionId: 'a1' }) }
  )
  expect(res.status).toBe(401)
})

it('일괄 승인: bearer 만 보내면 401', async () => {
  const res = await BULK(
    new NextRequest('http://x/api/agent/actions/bulk', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'approve', actionIds: ['a1', 'a2'] }),
    })
  )
  expect(res.status).toBe(401)
})
