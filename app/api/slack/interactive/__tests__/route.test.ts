/** @jest-environment node */
import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { approveAndExecute, rejectAction } from '@/lib/agent/actions/execute'
import { postResponseUrl } from '@/lib/slack/client'
import { resolveSlackMember } from '@/lib/slack/member-link'
import { syncSlackDecision } from '@/lib/slack/sync-decision'
import { cancelJob } from '@/lib/agent/jobs/job'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { deliverReply } from '@/lib/agent/turns/reply'
import { POST } from '../route'

// after() 로 미룬 작업을 모아 두었다가 테스트가 flush 로 끝나기를 기다린다.
const mockAfter: Promise<unknown>[] = []
const flush = () => Promise.all(mockAfter.splice(0))
jest.mock('next/server', () => ({
  after: (fn: () => unknown) => {
    mockAfter.push(Promise.resolve().then(fn))
  },
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))
jest.mock('@/lib/prisma', () => ({
  prisma: {
    agentPendingAction: { findUnique: jest.fn() },
    agentJob: { findUnique: jest.fn() },
    slackInstallation: { findUnique: jest.fn() },
  },
}))
jest.mock('@/lib/slack/verify', () => ({ verifySlackSignature: () => true }))
jest.mock('@/lib/slack/client', () => ({ postResponseUrl: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/lib/slack/sync-decision', () => ({ syncSlackDecision: jest.fn() }))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'xoxb-test' }))
jest.mock('@/lib/slack/member-link', () => ({ resolveSlackMember: jest.fn() }))
jest.mock('@/lib/agent/jobs/job', () => ({ cancelJob: jest.fn() }))
jest.mock('@/lib/agent/jobs/card', () => ({ deliverJobCard: jest.fn() }))
jest.mock('@/lib/agent/turns/reply', () => ({ deliverReply: jest.fn() }))
jest.mock('@/lib/agent/actions/execute', () => ({
  approveAndExecute: jest.fn(),
  rejectAction: jest.fn(),
}))

const p = prisma as unknown as {
  agentPendingAction: { findUnique: jest.Mock }
  agentJob: { findUnique: jest.Mock }
  slackInstallation: { findUnique: jest.Mock }
}
const member = resolveSlackMember as jest.Mock
const sync = syncSlackDecision as jest.Mock
const approve = approveAndExecute as jest.Mock
const reject = rejectAction as jest.Mock
const ephemeral = postResponseUrl as jest.Mock

function click(actionIdName = 'agent_action_approve', value = 'act-1') {
  const payload = {
    type: 'block_actions',
    user: { id: 'U1' },
    team: { id: 'T1' },
    channel: { id: 'C1' },
    response_url: 'https://hooks.slack.test/r',
    actions: [{ action_id: actionIdName, value }],
  }
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
  return { text: async () => body, headers: new Headers() } as unknown as NextRequest
}

beforeEach(() => {
  jest.clearAllMocks()
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'act-1',
    status: 'PENDING',
    spaceId: 'space-1',
    slackChannelId: 'C1',
    actionType: 'x',
    payload: {},
  })
  p.slackInstallation.findUnique.mockResolvedValue({
    teamId: 'T1',
    botToken: 'enc',
    botTokenIv: 'v1',
  })
  approve.mockResolvedValue({ ok: true, status: 'EXECUTED', result: null })
  reject.mockResolvedValue({ ok: false, status: 'REJECTED' })
})

test('Slack 연결이 없는 사용자 → 결정 없음 + 안내', async () => {
  member.mockResolvedValue(null)
  await POST(click())
  expect(approve).not.toHaveBeenCalled()
  expect(ephemeral.mock.calls[0][1].text).toContain('Slack 연결')
})

test('승인자는 연결된 구성원의 User.id 로 넘어간다', async () => {
  member.mockResolvedValue({ userId: 'u-admin', role: 'ADMIN' })
  await POST(click())
  expect(member).toHaveBeenCalledWith(
    expect.objectContaining({ spaceId: 'space-1', teamId: 'T1', slackUserId: 'U1' })
  )
  expect(approve).toHaveBeenCalledWith('act-1', 'u-admin')
  expect(sync).toHaveBeenCalledWith('act-1')
})

test('역할 부족(FORBIDDEN) → 안내만, 메시지 동기화 없음', async () => {
  member.mockResolvedValue({ userId: 'u-member', role: 'MEMBER' })
  approve.mockResolvedValue({
    ok: false,
    status: 'FORBIDDEN',
    message: '승인 권한이 없습니다(ADMIN 이상 필요).',
  })
  await POST(click())
  expect(ephemeral.mock.calls[0][1].text).toContain('ADMIN')
  expect(sync).not.toHaveBeenCalled()
})

test('지출 제안을 ADMIN 이 승인(FORBIDDEN) → 지출 제안 안내', async () => {
  member.mockResolvedValue({ userId: 'u-admin', role: 'ADMIN' })
  approve.mockResolvedValue({
    ok: false,
    status: 'FORBIDDEN',
    message:
      '지출 제안은 OWNER(회사 대표 계정)만 승인할 수 있습니다. 워크덱 승인 화면에서 승인하세요.',
  })
  await POST(click())
  expect(ephemeral.mock.calls[0][1].text).toContain('지출 제안')
})

test('거부 → rejectAction(User.id)', async () => {
  member.mockResolvedValue({ userId: 'u-admin', role: 'ADMIN' })
  await POST(click('agent_action_reject'))
  expect(reject).toHaveBeenCalledWith('act-1', 'u-admin')
})

test('다른 team 의 설치 → 조용히 무시(기존 테넌트 가드 유지)', async () => {
  p.slackInstallation.findUnique.mockResolvedValue({
    teamId: 'T2',
    botToken: 'e',
    botTokenIv: 'v1',
  })
  await POST(click())
  expect(member).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
})

test('가드는 액션 Space의 설치를 spaceId로 찾는다(같은 team을 여러 Space가 공유)', async () => {
  member.mockResolvedValue({ userId: 'u-admin', role: 'ADMIN' })
  await POST(click())
  expect(p.slackInstallation.findUnique).toHaveBeenCalledWith(
    expect.objectContaining({ where: { spaceId: 'space-1' } })
  )
  expect(approve).toHaveBeenCalledWith('act-1', 'u-admin')
})

test('같은 team이라도 다른 Space 채널에서 누르면 무시', async () => {
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'act-1',
    spaceId: 'space-1',
    slackChannelId: 'C_SPACE1',
    actionType: 'x',
    payload: {},
  })
  await POST(click()) // payload.channel.id = 'C1'
  expect(member).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
})

test('대기 상태가 아닌 액션 → 연결 조회·결정 없이 안내만', async () => {
  p.agentPendingAction.findUnique.mockResolvedValue({
    id: 'act-1',
    status: 'EXECUTED',
    spaceId: 'space-1',
    slackChannelId: 'C1',
    actionType: 'x',
    payload: {},
  })
  await POST(click())
  expect(member).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(ephemeral.mock.calls[0][1].text).toContain('이미 처리')
})

describe('작업 카드 취소 버튼(job_cancel)', () => {
  const cancel = cancelJob as jest.Mock
  const card = deliverJobCard as jest.Mock
  beforeEach(() => {
    p.agentJob.findUnique.mockResolvedValue({
      id: 'job-1',
      spaceId: 'space-1',
      channelId: 'C1',
      requesterUserId: 'u-req',
      status: 'RUNNING',
    })
    cancel.mockResolvedValue([])
  })
  const press = async () => {
    const res = await POST(click('job_cancel', 'job-1'))
    await flush()
    return res
  }

  test('요청자 본인 → cancelJob(User.id) + 카드 갱신', async () => {
    member.mockResolvedValue({ userId: 'u-req', role: 'MEMBER' })
    await press()
    expect(member).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: 'space-1', teamId: 'T1', slackUserId: 'U1' })
    )
    expect(cancel).toHaveBeenCalledWith('job-1', 'u-req')
    expect(card).toHaveBeenCalledWith('job-1', expect.anything())
    expect(approve).not.toHaveBeenCalled()
  })

  test('응답은 느린 users.info·취소 잠금을 기다리지 않고 먼저 돌아온다', async () => {
    let release!: () => void
    member.mockReturnValue(
      new Promise((r) => (release = () => r({ userId: 'u-req', role: 'MEMBER' })))
    )
    cancel.mockResolvedValue(['t-queued', 't-running'])
    const res = await POST(click('job_cancel', 'job-1')) // member 가 아직 대기 중
    expect(res.status).toBe(200)
    expect(cancel).not.toHaveBeenCalled()
    release()
    await flush()
    expect(cancel).toHaveBeenCalledWith('job-1', 'u-req')
    // 취소로 닫힌 턴의 안내 답글도 바로 보낸다
    expect((deliverReply as jest.Mock).mock.calls.map((c) => c[0])).toEqual([
      't-queued',
      't-running',
    ])
  })

  test('거절된 사용자는 응답 뒤에도 ephemeral 거절 안내를 받는다', async () => {
    member.mockResolvedValue({ userId: 'u-other', role: 'MEMBER' })
    const res = await POST(click('job_cancel', 'job-1'))
    expect(res.status).toBe(200)
    await flush()
    expect(ephemeral.mock.calls[0][1].text).toContain('요청자 본인이나 관리자만')
    expect(cancel).not.toHaveBeenCalled()
  })

  test('취소 처리 중 오류가 나면 사용자에게 실패를 ephemeral 로 알린다', async () => {
    member.mockResolvedValue({ userId: 'u-req', role: 'MEMBER' })
    cancel.mockRejectedValue(new Error('db down'))
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    const res = await POST(click('job_cancel', 'job-1'))
    expect(res.status).toBe(200)
    await flush()
    expect(ephemeral.mock.calls.at(-1)[1].text).toContain('취소하지 못했어요')
    spy.mockRestore()
  })

  test('요청자가 아닌 ADMIN → 허용', async () => {
    member.mockResolvedValue({ userId: 'u-admin', role: 'ADMIN' })
    await press()
    expect(cancel).toHaveBeenCalledWith('job-1', 'u-admin')
  })

  test('요청자가 아닌 MEMBER → 거절 안내, 취소 없음', async () => {
    member.mockResolvedValue({ userId: 'u-other', role: 'MEMBER' })
    await press()
    expect(cancel).not.toHaveBeenCalled()
    expect(ephemeral.mock.calls[0][1].text).toContain('요청자 본인이나 관리자만')
  })

  test('다른 team 의 설치 → 조용히 무시', async () => {
    p.slackInstallation.findUnique.mockResolvedValue({
      teamId: 'T2',
      botToken: 'e',
      botTokenIv: 'v1',
    })
    await press()
    expect(member).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  test('다른 채널에서 누른 버튼 → 무시', async () => {
    p.agentJob.findUnique.mockResolvedValue({
      id: 'job-1',
      spaceId: 'space-1',
      channelId: 'C9',
      requesterUserId: 'u-req',
      status: 'RUNNING',
    })
    await press()
    expect(member).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  test('종료된 Job → no-op 안내(Slack 연결 조회 전에 끝냄)', async () => {
    p.agentJob.findUnique.mockResolvedValue({
      id: 'job-1',
      spaceId: 'space-1',
      channelId: 'C1',
      requesterUserId: 'u-req',
      status: 'DONE',
    })
    await press()
    expect(member).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(ephemeral.mock.calls[0][1].text).toContain('이미')
  })

  test('Slack 연결 없는 사용자 → 취소 없음 + 안내', async () => {
    member.mockResolvedValue(null)
    await press()
    expect(cancel).not.toHaveBeenCalled()
    expect(ephemeral.mock.calls[0][1].text).toContain('Slack 연결')
  })

  test('cancelJob 이 false(경합으로 이미 종료) → 카드 갱신 없이 안내', async () => {
    member.mockResolvedValue({ userId: 'u-req', role: 'MEMBER' })
    cancel.mockResolvedValue(false)
    await press()
    expect(ephemeral.mock.calls[0][1].text).toContain('이미')
  })
})
