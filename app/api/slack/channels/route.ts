/**
 * /api/slack/channels — Space의 Slack 설치·용도별 채널 현황 관리(전부 ADMIN).
 *   GET    — 설치 여부 + 등록된 채널 목록(전체 kind, 필터 없음).
 *   POST   — { channelId, channelName?, kind? } 용도 채널 등록. kind는
 *            "approvals"(기본)|"notifications"|"inquiry"(문의 관리 알림, Space당 1개, 교체)|"agent"(여러 개, 추가). 설치 없으면 404.
 *            같은 Slack team의 다른 Space가 등록한 채널이면 409(registerSpaceChannel).
 *   PATCH  — { channelId, defaultAgentId|null } 에이전트 채널(kind=agent)의 기본 에이전트 지정·해제.
 *            에이전트는 같은 Space 의 ACTIVE kind=agent 여야 한다. 채널이 없으면 404, 에이전트가 맞지 않으면 400.
 *   DELETE — ?kind=approvals|notifications|inquiry 채널 제거(기본 approvals).
 *            ?kind=agent&channelId=C… 에이전트 채널 하나 제거(없으면 404).
 */
import { NextRequest, NextResponse } from 'next/server'
import { getUser } from '@/hooks/use-user'
import { errorResponse, assertRole, resolveRequestedSpaceContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { AGENT_CHANNEL_KIND, registerSpaceChannel } from '@/lib/slack/tenant'

export const runtime = 'nodejs'

type ChannelKind = 'approvals' | 'notifications' | 'inquiry' | typeof AGENT_CHANNEL_KIND
const VALID_KINDS: ChannelKind[] = ['approvals', 'notifications', 'inquiry', AGENT_CHANNEL_KIND]
const KIND_ERROR = 'kind는 approvals, notifications, inquiry, agent만 허용됩니다'

function parseKind(raw: string | null): ChannelKind | null {
  if (!raw) return 'approvals'
  return VALID_KINDS.includes(raw as ChannelKind) ? (raw as ChannelKind) : null
}

async function requireAdminSpace(
  req: NextRequest
): Promise<{ error: NextResponse } | { spaceId: string; space: { id: string; name: string } }> {
  const user = await getUser()
  if (!user) return { error: errorResponse('인증이 필요합니다', 401) }
  const ctx = await resolveRequestedSpaceContext(req.nextUrl.searchParams.get('spaceId'))
  if ('error' in ctx) return { error: ctx.error }
  const roleError = assertRole(ctx.role, 'ADMIN')
  if (roleError) return { error: roleError }
  return { spaceId: ctx.space.id, space: ctx.space }
}

export async function GET(req: NextRequest) {
  const ctx = await requireAdminSpace(req)
  if ('error' in ctx) return ctx.error

  const installation = await prisma.slackInstallation.findUnique({
    where: { spaceId: ctx.spaceId },
    select: { teamId: true, teamName: true, botUserId: true, scope: true, createdAt: true },
  })
  const channels = await prisma.spaceSlackChannel.findMany({
    where: { spaceId: ctx.spaceId },
    select: {
      id: true,
      channelId: true,
      channelName: true,
      kind: true,
      defaultAgentId: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  })
  // 기본 에이전트 선택 목록용 — 이름만.
  const agents = await prisma.spaceAgent.findMany({
    where: { spaceId: ctx.spaceId, kind: 'agent', status: 'ACTIVE' },
    select: { id: true, name: true },
    orderBy: { createdAt: 'asc' },
  })

  return NextResponse.json({
    installed: Boolean(installation),
    installation,
    channels,
    agents,
    space: ctx.space,
  })
}

export async function POST(req: NextRequest) {
  const ctx = await requireAdminSpace(req)
  if ('error' in ctx) return ctx.error

  const body = (await req.json().catch(() => ({}))) as {
    channelId?: string
    channelName?: string
    kind?: string
  }
  const channelId = body.channelId?.trim()
  if (!channelId) return errorResponse('channelId는 필수입니다', 400)

  const kind = parseKind(body.kind ?? null)
  if (!kind) return errorResponse(KIND_ERROR, 400)

  // 같은 Slack team의 다른 Space가 이미 등록한 채널이면 거부 — 채널 → Space가 하나로 정해져야 한다.
  // 검사와 등록은 registerSpaceChannel이 Space 설치 lock + (team, channel) lock 안에서 한다(동시 등록·재연결 경합 차단).
  // 설치 확인도 lock 안에서 한다(FK: SpaceSlackChannel.spaceId → SlackInstallation.spaceId).
  const registered = await registerSpaceChannel({
    spaceId: ctx.spaceId,
    channelId,
    channelName: body.channelName?.trim() || null,
    kind,
  })
  if (!registered.ok && registered.reason === 'not_installed')
    return errorResponse('Slack 설치가 없습니다. 먼저 연동을 완료하세요', 404)
  if (!registered.ok)
    return errorResponse('같은 Slack 워크스페이스의 다른 작업 공간이 이미 쓰는 채널입니다', 409)
  return NextResponse.json({ channel: registered.channel })
}

export async function PATCH(req: NextRequest) {
  const ctx = await requireAdminSpace(req)
  if ('error' in ctx) return ctx.error

  const body = (await req.json().catch(() => null)) as {
    channelId?: unknown
    defaultAgentId?: unknown
  } | null
  const channelId = typeof body?.channelId === 'string' ? body.channelId.trim() : ''
  const agentId = body?.defaultAgentId
  if (!channelId || !(agentId === null || (typeof agentId === 'string' && agentId))) {
    return errorResponse('channelId와 defaultAgentId(null 가능)가 필요합니다', 400)
  }

  const channel = await prisma.spaceSlackChannel.findFirst({
    where: { spaceId: ctx.spaceId, kind: AGENT_CHANNEL_KIND, channelId },
    select: { id: true },
  })
  if (!channel) return errorResponse('등록된 에이전트 채널이 아닙니다', 404)

  if (agentId !== null) {
    const agent = await prisma.spaceAgent.findFirst({
      where: { id: agentId as string, spaceId: ctx.spaceId, kind: 'agent', status: 'ACTIVE' },
      select: { id: true },
    })
    if (!agent) return errorResponse('이 작업 공간의 사용 중인 에이전트만 지정할 수 있습니다', 400)
  }

  await prisma.spaceSlackChannel.update({
    where: { id: channel.id },
    data: { defaultAgentId: agentId as string | null },
  })
  return NextResponse.json({ ok: true, defaultAgentId: agentId })
}

export async function DELETE(req: NextRequest) {
  const ctx = await requireAdminSpace(req)
  if ('error' in ctx) return ctx.error

  const url = new URL(req.url)
  const kind = parseKind(url.searchParams.get('kind'))
  if (!kind) return errorResponse(KIND_ERROR, 400)

  if (kind === AGENT_CHANNEL_KIND) {
    const channelId = url.searchParams.get('channelId')?.trim()
    if (!channelId) return errorResponse('channelId는 필수입니다', 400)
    const { count } = await prisma.spaceSlackChannel.deleteMany({
      where: { spaceId: ctx.spaceId, kind, channelId },
    })
    if (count === 0) return errorResponse('등록된 에이전트 채널이 아닙니다', 404)
    return NextResponse.json({ ok: true })
  }

  await prisma.spaceSlackChannel.deleteMany({
    where: { spaceId: ctx.spaceId, kind },
  })

  return NextResponse.json({ ok: true })
}
