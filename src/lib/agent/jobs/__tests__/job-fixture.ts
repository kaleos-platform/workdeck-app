/** Job e2e 공통 시드 — 파일마다 suffix 로 id 를 달리해 서로 간섭하지 않는다. */
import { prisma } from '@/lib/prisma'
import { createJobWithTurn } from '../job'
import { expireOne, lockThread, type NewTurnInput } from '@/lib/agent/turns/queue'

/** 새 메시지로 만든 Job 은 항상 jobId 가 있다 — 테스트에서 null 처리를 줄인다. */
export const createJob = async (i: NewTurnInput) => {
  const r = await createJobWithTurn(i)
  return { ...r, id: r.id as string, jobId: r.jobId as string }
}

export const input = {
  text: 'hi',
  history: [],
  historySource: 'none' as const,
  files: [],
  notes: [],
}

export function jobFixture(suffix: string) {
  const SPACE_ID = `e2e00000-0000-4000-8000-0000000000${suffix}`
  const USER_ID = `e2e00000-0000-4000-8000-0000000001${suffix}`
  const AGENT_ID = `e2ejobagent${suffix}`.padEnd(22, '0')
  let seq = 0
  return {
    SPACE_ID,
    USER_ID,
    AGENT_ID,
    turnInput: (threadTs = '1.0') => {
      const n = ++seq
      return {
        spaceId: SPACE_ID,
        agentId: AGENT_ID,
        executor: 'workdeck' as const,
        channelId: 'C1',
        threadTs,
        messageTs: `${threadTs}.${String(n).padStart(6, '0')}`,
        requesterUserId: USER_ID,
        requesterSlackUserId: 'U1',
        input,
        untrustedContext: false,
      }
    },
    /** 테스트 전용: 이 스레드의 기한 지난 턴만 정리한다(reapExpired 는 다른 스위트의 행도 건드린다). 정리한 턴 id 를 돌려준다. */
    reapThread: (threadTs: string) =>
      prisma.$transaction(async (tx) => {
        const key = { spaceId: SPACE_ID, channelId: 'C1', threadTs }
        await lockThread(tx, key)
        const now = new Date()
        const rows = await tx.agentTurn.findMany({
          where: { ...key, status: { in: ['QUEUED', 'RUNNING'] }, deadlineAt: { lt: now } },
          select: { id: true },
        })
        const done: string[] = []
        for (const r of rows) if (await expireOne(tx, r.id, now)) done.push(r.id)
        return done
      }),
    cleanup: async () => {
      await prisma.agentConversation.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.toolAuditLog.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.agentPendingAction.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.agentTurn.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.agentJob.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.hiringPosting.deleteMany({ where: { spaceId: SPACE_ID } })
    },
    seed: async () => {
      await prisma.user.deleteMany({ where: { id: USER_ID } })
      await prisma.space.deleteMany({ where: { id: SPACE_ID } })
      await prisma.user.create({
        data: { id: USER_ID, email: `e2e-job-${suffix}@throwaway.test`, name: 'J' },
      })
      await prisma.space.create({
        data: { id: SPACE_ID, name: `E2E Job ${suffix}`, type: 'PERSONAL' },
      })
      await prisma.spaceMember.create({
        data: { spaceId: SPACE_ID, userId: USER_ID, role: 'ADMIN' },
      })
      await prisma.spaceAgent.create({
        data: {
          id: AGENT_ID,
          spaceId: SPACE_ID,
          name: 'E2E Job 에이전트',
          kind: 'agent',
          scopes: ['hiring:write'],
          writeGrants: { 'hiring:write': { userId: USER_ID, at: '2026-12-01T00:00:00Z' } },
          executor: 'workdeck',
        },
      })
      // 작업 자격 바로 실행(update_draft) 시나리오용 채용 덱
      await prisma.deckApp.upsert({
        where: { id: 'recruiting' },
        update: {},
        create: { id: 'recruiting', name: 'recruiting' },
      })
      await prisma.deckInstance.create({
        data: { spaceId: SPACE_ID, deckAppId: 'recruiting', isActive: true },
      })
    },
    /** 공고 초안과 그 공고를 고치는 PENDING 제안(작업 자격 turn:<credId>)을 만든다. */
    makeDraftAction: async (credentialId: string, workId: string, title: string) => {
      const posting = await prisma.hiringPosting.create({
        data: { spaceId: SPACE_ID, title: '원래 제목', status: 'DRAFT' },
      })
      const action = await prisma.agentPendingAction.create({
        data: {
          spaceId: SPACE_ID,
          deckKey: 'recruiting',
          actionType: 'recruiting.posting.update_draft',
          payload: { postingId: posting.id, title },
          summary: 'update_draft',
          source: 'WORKDECK_AGENT',
          actorType: 'agent',
          actorId: AGENT_ID,
          actorTokenId: `turn:${credentialId}`,
          requesterUserId: USER_ID,
          workId,
          expiresAt: new Date(Date.now() + 60 * 60_000),
          baseVersion: posting.updatedAt.toISOString(),
        },
      })
      return { postingId: posting.id, actionId: action.id }
    },
    teardown: async () => {
      await prisma.deckInstance.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.spaceAgent.deleteMany({ where: { spaceId: SPACE_ID } })
      await prisma.space.deleteMany({ where: { id: SPACE_ID } })
      await prisma.user.deleteMany({ where: { id: USER_ID } })
    },
  }
}
