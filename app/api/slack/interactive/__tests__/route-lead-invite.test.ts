/** @jest-environment node */
import type { NextRequest } from 'next/server'
import { handleLeadInviteButton } from '@/lib/marketing/lead-slack-invite'
import { verifySlackSignature } from '@/lib/slack/verify'
import { POST } from '../route'

const after = jest.fn((fn: () => unknown) => void fn())
jest.mock('next/server', () => ({
  after: (fn: () => unknown) => after(fn),
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/slack/verify', () => ({ verifySlackSignature: jest.fn() }))
jest.mock('@/lib/slack/client', () => ({ postResponseUrl: jest.fn() }))
jest.mock('@/lib/slack/sync-decision', () => ({ syncSlackDecision: jest.fn() }))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: jest.fn() }))
jest.mock('@/lib/slack/member-link', () => ({ resolveSlackMember: jest.fn() }))
jest.mock('@/lib/agent/actions/execute', () => ({
  approveAndExecute: jest.fn(),
  rejectAction: jest.fn(),
}))
jest.mock('@/lib/sentry/slack-approve', () => ({
  handleSentryAnalyzeRequest: jest.fn(),
  handleSentryAutofixApprove: jest.fn(),
}))
jest.mock('@/lib/marketing/lead-slack-invite', () => ({
  handleLeadInviteButton: jest.fn().mockResolvedValue(undefined),
}))

function click() {
  const payload = {
    type: 'block_actions',
    user: { id: 'U1' },
    team: { id: 'T1' },
    channel: { id: 'C1' },
    response_url: 'https://hooks.slack.test/r',
    message: { blocks: [{ block_id: 'lead_info' }] },
    actions: [{ action_id: 'lead_invite_send', value: 'cabc' }],
  }
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
  return { text: async () => body, headers: new Headers() } as unknown as NextRequest
}

beforeEach(() => jest.clearAllMocks())

it('서명 실패는 401, 처리 없음', async () => {
  jest.mocked(verifySlackSignature).mockReturnValue(false)
  expect((await POST(click())).status).toBe(401)
  expect(after).not.toHaveBeenCalled()
})

it('lead_invite_send 는 즉시 200 + after() 로 핸들러 호출', async () => {
  jest.mocked(verifySlackSignature).mockReturnValue(true)
  expect((await POST(click())).status).toBe(200)
  expect(after).toHaveBeenCalledTimes(1)
  expect(handleLeadInviteButton).toHaveBeenCalledWith({
    value: 'cabc',
    teamId: 'T1',
    channelId: 'C1',
    slackUserId: 'U1',
    responseUrl: 'https://hooks.slack.test/r',
    messageBlocks: [{ block_id: 'lead_info' }],
  })
})
