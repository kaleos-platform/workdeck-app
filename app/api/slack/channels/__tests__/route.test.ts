/** @jest-environment node */
// /api/slack/channels — kind 파라미터화(approvals|notifications) 회귀.
// getUser · resolveRequestedSpaceContext · assertRole · prisma 모두 mock.

import { NextRequest } from 'next/server'

jest.mock('@/hooks/use-user', () => ({
  getUser: jest.fn(),
}))

jest.mock('@/lib/api-helpers', () => ({
  errorResponse: (msg: string, status: number) =>
    new Response(JSON.stringify({ message: msg }), { status }),
  assertRole: jest.fn(() => null),
  resolveRequestedSpaceContext: jest.fn(),
}))

jest.mock('@/lib/prisma', () => ({
  prisma: {
    slackInstallation: { findUnique: jest.fn() },
    spaceSlackChannel: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    spaceAgent: { findMany: jest.fn(), findFirst: jest.fn() },
  },
}))

jest.mock('@/lib/slack/tenant', () => ({
  AGENT_CHANNEL_KIND: 'agent',
  registerSpaceChannel: jest.fn(),
}))

import { getUser } from '@/hooks/use-user'
import { assertRole, resolveRequestedSpaceContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { registerSpaceChannel } from '@/lib/slack/tenant'
import { GET, POST, PATCH, DELETE } from '../route'

const mockGetUser = getUser as jest.Mock
const mockResolveSpaceContext = resolveRequestedSpaceContext as jest.Mock
const mockPrisma = prisma as unknown as {
  slackInstallation: { findUnique: jest.Mock }
  spaceSlackChannel: {
    findMany: jest.Mock
    findFirst: jest.Mock
    update: jest.Mock
    upsert: jest.Mock
    deleteMany: jest.Mock
  }
  spaceAgent: { findMany: jest.Mock; findFirst: jest.Mock }
}

function postReq(body: unknown) {
  return new NextRequest('http://localhost/api/slack/channels', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

function deleteReq(qs: string) {
  return new NextRequest(`http://localhost/api/slack/channels${qs}`, { method: 'DELETE' })
}

describe('/api/slack/channels', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGetUser.mockResolvedValue({ id: 'user-1' })
    mockResolveSpaceContext.mockResolvedValue({
      user: { id: 'user-1' },
      space: { id: 'space-1' },
      role: 'ADMIN',
    })
    mockPrisma.spaceAgent.findMany.mockResolvedValue([])
    ;(registerSpaceChannel as jest.Mock).mockResolvedValue({
      ok: true,
      channel: { id: 'ch1', channelId: 'C1', channelName: null, kind: 'approvals' },
    })
  })

  test('GET — 필터 없이 전체 kind 채널을 반환(변경 없음)', async () => {
    mockPrisma.slackInstallation.findUnique.mockResolvedValue({ teamName: 'Acme' })
    mockPrisma.spaceSlackChannel.findMany.mockResolvedValue([
      { id: '1', channelId: 'C1', channelName: null, kind: 'approvals', createdAt: new Date() },
      { id: '2', channelId: 'C2', channelName: null, kind: 'notifications', createdAt: new Date() },
    ])
    const res = await GET(new NextRequest('http://localhost/api/slack/channels'))
    const json = await res!.json()
    expect(json.installed).toBe(true)
    expect(json.channels).toHaveLength(2)
  })

  test('POST — kind 미지정 시 approvals로 upsert(하위 호환)', async () => {
    const res = await POST(postReq({ channelId: 'C1' }))
    expect(res!.status).toBe(200)
    expect(registerSpaceChannel).toHaveBeenCalledWith({
      spaceId: 'space-1',
      channelId: 'C1',
      channelName: null,
      kind: 'approvals',
    })
  })

  test('POST — kind=notifications 지정 시 해당 kind로 upsert', async () => {
    const res = await POST(postReq({ channelId: 'C2', kind: 'notifications' }))
    expect(res!.status).toBe(200)
    expect(registerSpaceChannel).toHaveBeenCalledWith({
      spaceId: 'space-1',
      channelId: 'C2',
      channelName: null,
      kind: 'notifications',
    })
  })

  test('POST — 같은 team의 다른 Space가 등록한 채널은 409', async () => {
    ;(registerSpaceChannel as jest.Mock).mockResolvedValue({ ok: false, reason: 'taken' })
    const res = await POST(postReq({ channelId: 'C_TAKEN', kind: 'approvals' }))
    expect(res!.status).toBe(409)
    expect(registerSpaceChannel).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'C_TAKEN', spaceId: 'space-1' })
    )
  })

  test('POST — Slack 설치가 없으면 404(lock 안에서 확인)', async () => {
    ;(registerSpaceChannel as jest.Mock).mockResolvedValue({ ok: false, reason: 'not_installed' })
    const res = await POST(postReq({ channelId: 'C1' }))
    expect(res!.status).toBe(404)
  })

  test('POST — 잘못된 kind는 400', async () => {
    const res = await POST(postReq({ channelId: 'C1', kind: 'bogus' }))
    expect(res!.status).toBe(400)
    expect(registerSpaceChannel).not.toHaveBeenCalled()
  })

  test('DELETE — kind 미지정 시 approvals만 제거(하위 호환)', async () => {
    mockPrisma.spaceSlackChannel.deleteMany.mockResolvedValue({ count: 1 })
    const res = await DELETE(deleteReq(''))
    expect(res!.status).toBe(200)
    expect(mockPrisma.spaceSlackChannel.deleteMany).toHaveBeenCalledWith({
      where: { spaceId: 'space-1', kind: 'approvals' },
    })
  })

  test('DELETE — ?kind=notifications 지정 시 해당 kind만 제거', async () => {
    mockPrisma.spaceSlackChannel.deleteMany.mockResolvedValue({ count: 1 })
    const res = await DELETE(deleteReq('?kind=notifications'))
    expect(res!.status).toBe(200)
    expect(mockPrisma.spaceSlackChannel.deleteMany).toHaveBeenCalledWith({
      where: { spaceId: 'space-1', kind: 'notifications' },
    })
  })

  test('POST — kind=agent로 에이전트 채널 추가, 다른 Space 채널이면 409', async () => {
    expect((await POST(postReq({ channelId: 'CA1', kind: 'agent' })))!.status).toBe(200)
    expect(registerSpaceChannel).toHaveBeenCalledWith(
      expect.objectContaining({ spaceId: 'space-1', channelId: 'CA1', kind: 'agent' })
    )
    ;(registerSpaceChannel as jest.Mock).mockResolvedValue({ ok: false, reason: 'taken' })
    expect((await POST(postReq({ channelId: 'C_TAKEN', kind: 'agent' })))!.status).toBe(409)
  })

  test('DELETE — kind=agent는 channelId 하나만 제거', async () => {
    mockPrisma.spaceSlackChannel.deleteMany.mockResolvedValue({ count: 1 })
    const res = await DELETE(deleteReq('?kind=agent&channelId=CA1&spaceId=space-1'))
    expect(res!.status).toBe(200)
    expect(mockPrisma.spaceSlackChannel.deleteMany).toHaveBeenCalledWith({
      where: { spaceId: 'space-1', kind: 'agent', channelId: 'CA1' },
    })
  })

  test('DELETE — kind=agent에 channelId가 없으면 400, 등록되지 않은 채널이면 404', async () => {
    expect((await DELETE(deleteReq('?kind=agent')))!.status).toBe(400)
    expect(mockPrisma.spaceSlackChannel.deleteMany).not.toHaveBeenCalled()
    mockPrisma.spaceSlackChannel.deleteMany.mockResolvedValue({ count: 0 })
    expect((await DELETE(deleteReq('?kind=agent&channelId=CX')))!.status).toBe(404)
  })

  test('DELETE — ADMIN이 아니면 에이전트 채널을 지우지 못한다', async () => {
    ;(assertRole as jest.Mock).mockReturnValueOnce(new Response('{}', { status: 403 }))
    expect((await DELETE(deleteReq('?kind=agent&channelId=CA1')))!.status).toBe(403)
    expect(mockPrisma.spaceSlackChannel.deleteMany).not.toHaveBeenCalled()
  })

  test('DELETE — 잘못된 kind는 400', async () => {
    const res = await DELETE(deleteReq('?kind=bogus'))
    expect(res!.status).toBe(400)
    expect(mockPrisma.spaceSlackChannel.deleteMany).not.toHaveBeenCalled()
  })
  describe('PATCH — 기본 에이전트', () => {
    const patchReq = (body: unknown) =>
      new NextRequest('http://localhost/api/slack/channels', {
        method: 'PATCH',
        body: JSON.stringify(body),
      })

    test('approvals 채널(agent 행이 아님)은 404', async () => {
      mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue(null)
      const res = await PATCH(patchReq({ channelId: 'CP1', defaultAgentId: 'ag1' }))
      expect(res!.status).toBe(404)
      expect(mockPrisma.spaceSlackChannel.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { spaceId: 'space-1', kind: 'agent', channelId: 'CP1' } })
      )
      expect(mockPrisma.spaceSlackChannel.update).not.toHaveBeenCalled()
    })

    test('다른 Space·비활성·integration 에이전트는 400', async () => {
      mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ id: 'row1' })
      mockPrisma.spaceAgent.findFirst.mockResolvedValue(null)
      const res = await PATCH(patchReq({ channelId: 'CA1', defaultAgentId: 'ag-other' }))
      expect(res!.status).toBe(400)
      expect(mockPrisma.spaceAgent.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ag-other', spaceId: 'space-1', kind: 'agent', status: 'ACTIVE' },
        })
      )
      expect(mockPrisma.spaceSlackChannel.update).not.toHaveBeenCalled()
    })

    test('정상 저장과 null 해제', async () => {
      mockPrisma.spaceSlackChannel.findFirst.mockResolvedValue({ id: 'row1' })
      mockPrisma.spaceAgent.findFirst.mockResolvedValue({ id: 'ag1' })
      expect((await PATCH(patchReq({ channelId: 'CA1', defaultAgentId: 'ag1' })))!.status).toBe(200)
      expect(mockPrisma.spaceSlackChannel.update).toHaveBeenLastCalledWith({
        where: { id: 'row1' },
        data: { defaultAgentId: 'ag1' },
      })
      expect((await PATCH(patchReq({ channelId: 'CA1', defaultAgentId: null })))!.status).toBe(200)
      expect(mockPrisma.spaceSlackChannel.update).toHaveBeenLastCalledWith({
        where: { id: 'row1' },
        data: { defaultAgentId: null },
      })
    })

    test('입력 오류 400, ADMIN 아니면 403', async () => {
      expect((await PATCH(patchReq({ channelId: 'CA1' })))!.status).toBe(400)
      ;(assertRole as jest.Mock).mockReturnValueOnce(new Response('{}', { status: 403 }))
      expect((await PATCH(patchReq({ channelId: 'CA1', defaultAgentId: null })))!.status).toBe(403)
    })
  })
})
