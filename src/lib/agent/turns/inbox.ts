import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { handleInbound, type InboundEvent } from './inbound'
import type { Deadline } from './types'

const LEASE_MS = 5 * 60_000
const MAX_ATTEMPTS = 3
const RECEIVED_GRACE_MS = 60_000

/** event_id 로 멱등 기록한다. 이미 있으면 inserted:false. */
export async function recordInboxEvent(e: {
  eventId: string
  teamId: string
  kind: 'mention' | 'message'
  event: InboundEvent
}): Promise<{ id: string; inserted: boolean }> {
  const { count } = await prisma.slackEventInbox.createMany({
    data: [
      {
        eventId: e.eventId,
        teamId: e.teamId,
        kind: e.kind,
        event: e.event as unknown as Prisma.InputJsonValue,
      },
    ],
    skipDuplicates: true, // INSERT … ON CONFLICT DO NOTHING
  })
  const row = await prisma.slackEventInbox.findUniqueOrThrow({
    where: { eventId: e.eventId },
    select: { id: true },
  })
  return { id: row.id, inserted: count === 1 }
}

/** 점유 → 처리 → DONE/IGNORED. 예외면 시도 3회 미만은 RECEIVED 로 되돌려 크론이 다시 집는다. */
export async function processInbox(id: string, deadline: Deadline): Promise<void> {
  const now = new Date()
  const claimed = await prisma.slackEventInbox.updateMany({
    where: {
      id,
      attempts: { lt: MAX_ATTEMPTS },
      OR: [{ status: 'RECEIVED' }, { status: 'PROCESSING', leaseUntil: { lt: now } }],
    },
    data: {
      status: 'PROCESSING',
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      attempts: { increment: 1 },
    },
  })
  if (claimed.count !== 1) return
  const row = await prisma.slackEventInbox.findUnique({ where: { id } })
  if (!row) return
  try {
    const out = await handleInbound(
      {
        ...(row.event as unknown as InboundEvent),
        teamId: row.teamId,
        kind: row.kind as InboundEvent['kind'],
      },
      deadline
    )
    await prisma.slackEventInbox.updateMany({
      where: { id, status: 'PROCESSING' },
      data: {
        status: out === 'ignored' ? 'IGNORED' : 'DONE',
        processedAt: new Date(),
        leaseUntil: null,
        error: null,
      },
    })
  } catch (e) {
    console.error('[slack] 수신함 처리 에러:', e)
    await prisma.slackEventInbox.updateMany({
      where: { id, status: 'PROCESSING' },
      data: {
        status: row.attempts < MAX_ATTEMPTS ? 'RECEIVED' : 'FAILED',
        leaseUntil: null,
        error: String(e).slice(0, 500),
      },
    })
  }
}

/** 크론용: 60초 넘게 RECEIVED 이거나 점유가 만료된 PROCESSING(시도 3회 미만), 오래된 순. 시도를 다 쓴 만료 행은 FAILED 로 닫는다. */
export async function pendingInboxIds(limit: number): Promise<string[]> {
  const now = new Date()
  await prisma.slackEventInbox.updateMany({
    where: { status: 'PROCESSING', leaseUntil: { lt: now }, attempts: { gte: MAX_ATTEMPTS } },
    data: { status: 'FAILED', leaseUntil: null, error: 'attempts exhausted (lease expired)' },
  })
  const rows = await prisma.slackEventInbox.findMany({
    where: {
      attempts: { lt: MAX_ATTEMPTS },
      OR: [
        { status: 'RECEIVED', createdAt: { lt: new Date(now.getTime() - RECEIVED_GRACE_MS) } },
        { status: 'PROCESSING', leaseUntil: { lt: now } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true },
  })
  return rows.map((r) => r.id)
}
