/**
 * POST /api/slack/interactive
 * Slack Block Kit 버튼(승인/거부) 콜백. 3초 내 200을 반환해야 한다(전부 DB 작업이라 충분).
 *
 * 보안(핵심): 이 채널은 Space 신뢰 경계다. 반드시 두 가지를 확인한다.
 *   1) action.spaceId 의 SlackInstallation.teamId === payload.team.id
 *      (한 team을 여러 Space가 공유할 수 있으므로 "이 team이 액션 Space에 설치됨"을 본다.
 *       다른 Slack workspace가 남의 액션을 결정할 수 없다).
 *   2) payload.channel.id === action.slackChannelId (원본 알림 채널에서만 결정).
 *   3) 누른 사람이 Slack 연결된 구성원이고 역할이 충분해야 한다(ADMIN 이상, 지출 제안은 OWNER).
 *      승인자는 구성원 User.id 로 기록한다.
 */
import { after, NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifySlackSignature } from '@/lib/slack/verify'
import { postResponseUrl } from '@/lib/slack/client'
import { approveAndExecute, rejectAction } from '@/lib/agent/actions/execute'
import {
  APPROVAL_DENY_ACTION_ID,
  APPROVAL_ONCE_ACTION_ID,
  deliverJobCard,
} from '@/lib/agent/jobs/card'
import { APPROVAL_KEY_RE, type ApprovalChoice } from '@/lib/agent/turns/approval'
import { finishToolAudit, startToolAudit } from '@/lib/agent/audit'
import { cancelJob } from '@/lib/agent/jobs/job'
import { deliverReply } from '@/lib/agent/turns/reply'
import { TERMINAL_JOB_STATUSES, lockJob, type JobStatus } from '@/lib/agent/jobs/state'
import { withTxRetry } from '@/lib/concurrency'
import { hasRole } from '@/lib/auth/roles'
import { syncSlackDecision } from '@/lib/slack/sync-decision'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { resolveSlackMember } from '@/lib/slack/member-link'
import { findTeamInstallationForSpace } from '@/lib/slack/tenant'
import { handleLeadInviteButton } from '@/lib/marketing/lead-slack-invite'
import { handleSentryAnalyzeRequest, handleSentryAutofixApprove } from '@/lib/sentry/slack-approve'

export const runtime = 'nodejs'

const APPROVE_ACTION = 'agent_action_approve'
const REJECT_ACTION = 'agent_action_reject'
const JOB_CANCEL_ACTION = 'job_cancel'
const LEAD_INVITE_ACTION = 'lead_invite_send'
const SENTRY_APPROVE_ACTION = 'sentry_autofix_approve'
const SENTRY_ANALYZE_ACTION = 'sentry_autofix_analyze'

interface BlockActionsPayload {
  type?: string
  user?: { id?: string }
  team?: { id?: string }
  channel?: { id?: string }
  response_url?: string
  message?: { ts?: string; blocks?: unknown[] }
  actions?: Array<{ action_id?: string; value?: string }>
}

// response_url로 ephemeral 안내를 보낸다(원본 메시지는 유지). 타임아웃은 client.ts에서 적용.
async function postEphemeral(responseUrl: string, text: string): Promise<void> {
  try {
    await postResponseUrl(responseUrl, {
      text,
      response_type: 'ephemeral',
      replace_original: false,
    })
  } catch (err) {
    console.error('[slack] ephemeral 응답 실패:', err)
  }
}

/**
 * 작업 카드 [취소] 버튼. 승인 분기와 같은 테넌트 가드(team 설치·원본 채널)를 지나고,
 * Slack 연결된 구성원 중 요청자 본인이거나 ADMIN 이상일 때만 cancelJob 을 부른다.
 * 3초 응답 뒤(after)에 실행되므로 거절·결과 안내는 모두 response_url ephemeral 로 보낸다.
 */
async function handleJobCancel(payload: BlockActionsPayload, jobId: string) {
  const teamId = payload.team?.id
  const slackUserId = payload.user?.id
  if (!teamId || !slackUserId) return
  const job = await prisma.agentJob.findUnique({
    where: { id: jobId },
    select: { id: true, spaceId: true, channelId: true, requesterUserId: true, status: true },
  })
  if (!job) return
  const installation = await findTeamInstallationForSpace(job.spaceId, teamId)
  if (!installation) return // cross-team 위조 — 조용히 무시
  if (payload.channel?.id !== job.channelId) return
  const reply = async (text: string) => {
    if (payload.response_url) await postEphemeral(payload.response_url, text)
  }
  if (TERMINAL_JOB_STATUSES.includes(job.status as JobStatus))
    return reply('이미 종료된 작업입니다.')

  const member = await resolveSlackMember({
    spaceId: job.spaceId,
    teamId,
    slackUserId,
    getBotToken: () => decryptBotToken(installation.botToken, installation.botTokenIv),
  })
  if (!member) {
    return reply(
      '워크덱 구성원과 Slack 연결이 없어 취소할 수 없습니다. 관리자에게 Slack 연결을 요청하세요.'
    )
  }
  if (member.userId !== job.requesterUserId && !hasRole(member.role, 'ADMIN')) {
    return reply('요청자 본인이나 관리자만 작업을 취소할 수 있습니다.')
  }
  const canceledTurnIds = await cancelJob(job.id, member.userId)
  if (!canceledTurnIds) return reply('이미 종료된 작업입니다.')
  // 카드를 바로 취소 상태로 덮고, 취소로 닫힌 턴의 안내 답글도 바로 보낸다(실패해도 tick 이 이어받는다).
  const deadline = { endsAt: Date.now() + 30_000 }
  await deliverJobCard(job.id, deadline)
  for (const id of canceledTurnIds) await deliverReply(id, deadline)
}

/**
 * 작업 카드 [이번만 승인]/[거부] 버튼(Hermes 명령 승인). value = `turnId:key`.
 * 취소 버튼과 같은 가드(team 설치·원본 채널) + 이 카드(message.ts === job.cardTs)에서 온 클릭만,
 * 턴 요청자 본인만 허용한다. 결정은 한 번의 조건부 UPDATE 로 기록하고(이중 클릭·만료·결과 기록 뒤 차단)
 * 같은 트랜잭션에서 Job stateVersion + 1 로 카드를 더럽힌다. 적용은 커넥터가 한다.
 */
async function handleJobApproval(
  payload: BlockActionsPayload,
  value: string,
  choice: ApprovalChoice
) {
  const teamId = payload.team?.id
  const slackUserId = payload.user?.id
  const sep = value.indexOf(':')
  if (!teamId || !slackUserId || sep < 0) return
  const turnId = value.slice(0, sep)
  const key = value.slice(sep + 1)
  if (!turnId || !APPROVAL_KEY_RE.test(key)) return
  const turn = await prisma.agentTurn.findUnique({
    where: { id: turnId },
    select: { id: true, spaceId: true, workId: true, jobId: true, requesterUserId: true },
  })
  if (!turn?.jobId) return
  const job = await prisma.agentJob.findUnique({
    where: { id: turn.jobId },
    select: { id: true, spaceId: true, channelId: true, cardTs: true },
  })
  if (!job || job.spaceId !== turn.spaceId) return
  const installation = await findTeamInstallationForSpace(job.spaceId, teamId)
  if (!installation) return // cross-team 위조 — 조용히 무시
  if (payload.channel?.id !== job.channelId) return
  // 다른 카드의 버튼 value 를 옮겨 붙인 클릭 차단.
  if (!job.cardTs || payload.message?.ts !== job.cardTs) return
  const reply = async (text: string) => {
    if (payload.response_url) await postEphemeral(payload.response_url, text)
  }
  const member = await resolveSlackMember({
    spaceId: job.spaceId,
    teamId,
    slackUserId,
    getBotToken: () => decryptBotToken(installation.botToken, installation.botTokenIv),
  })
  if (!member) {
    return reply(
      '워크덱 구성원과 Slack 연결이 없어 승인할 수 없습니다. 관리자에게 Slack 연결을 요청하세요.'
    )
  }
  if (member.userId !== turn.requesterUserId) return reply('요청자 본인만 승인할 수 있습니다.')
  const auditId = await startToolAudit({
    spaceId: turn.spaceId,
    workId: turn.workId,
    actor: { type: 'user', id: member.userId },
    requesterUserId: turn.requesterUserId,
    tool: 'agent-turn.approval',
    args: { choice, key },
  })
  const now = new Date()
  // 잠금 순서(Job → 턴)를 지키고 교착 시 다시 실행한다 — 조건부 UPDATE 라 재실행해도 한 번만 기록된다.
  const decided = await withTxRetry(() =>
    prisma.$transaction(async (tx) => {
      await lockJob(tx, job.id)
      const n = await tx.$executeRaw`
      UPDATE "AgentTurn" SET "pendingApproval" = "pendingApproval" || jsonb_build_object(
        'decision', ${choice}::text, 'decidedByUserId', ${member.userId}::text, 'decidedAt', ${now.toISOString()}::text)
      WHERE "id" = ${turn.id} AND "jobId" = ${job.id} AND "status" = 'RUNNING' AND "deadlineAt" > ${now}
        AND "pendingApproval"->>'key' = ${key}
        AND "pendingApproval"->'decision' IS NULL AND "pendingApproval"->'outcome' IS NULL`
      if (n === 0) return false
      await tx.$executeRaw`
      UPDATE "AgentJob" SET "stateVersion" = "stateVersion" + 1,
        "cardDirtyAt" = COALESCE("cardDirtyAt", ${now})
      WHERE "id" = ${job.id}`
      return true
    })
  )
  await finishToolAudit(auditId, {
    outcome: decided ? 'ok' : 'denied',
    durationMs: Date.now() - now.getTime(),
    decryptedCredentialIds: [],
  })
  if (!decided) return reply('이미 처리됐거나 만료된 요청입니다.')
  await deliverJobCard(job.id, { endsAt: Date.now() + 30_000 })
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text()
  const ok = verifySlackSignature({
    signingSecret: process.env.SLACK_SIGNING_SECRET ?? '',
    timestamp: req.headers.get('x-slack-request-timestamp'),
    rawBody,
    signature: req.headers.get('x-slack-signature'),
  })
  if (!ok) return NextResponse.json({ message: '서명 검증 실패' }, { status: 401 })

  // interactive는 application/x-www-form-urlencoded의 payload 필드에 JSON이 담긴다.
  const payloadStr = new URLSearchParams(rawBody).get('payload')
  if (!payloadStr) return NextResponse.json({ ok: true })

  let payload: BlockActionsPayload
  try {
    payload = JSON.parse(payloadStr)
  } catch {
    return NextResponse.json({ ok: true })
  }

  if (payload.type !== 'block_actions') return NextResponse.json({ ok: true })

  // 도입 신청 안내 메일 버튼 — 구성원 조회·발송이 3초를 넘길 수 있어 200을 먼저 돌려주고 after()에서 처리한다.
  const leadAction = payload.actions?.find((a) => a.action_id === LEAD_INVITE_ACTION)
  if (leadAction) {
    const responseUrl = payload.response_url
    if (responseUrl) {
      after(() =>
        handleLeadInviteButton({
          value: leadAction.value ?? '',
          teamId: payload.team?.id,
          channelId: payload.channel?.id,
          slackUserId: payload.user?.id,
          responseUrl,
          messageBlocks: payload.message?.blocks,
        })
      )
    }
    return NextResponse.json({ ok: true })
  }

  // Sentry 오류 수정안 승인(운영 Space 전용) — 에이전트 액션 조회보다 먼저 처리한다.
  // sentry_autofix_open 은 url 버튼이라 서버가 할 일이 없다.
  const sentryAction = payload.actions?.find(
    (a) => a.action_id === SENTRY_APPROVE_ACTION || a.action_id === SENTRY_ANALYZE_ACTION
  )
  if (sentryAction) {
    const handle =
      sentryAction.action_id === SENTRY_ANALYZE_ACTION
        ? handleSentryAnalyzeRequest
        : handleSentryAutofixApprove
    const text = await handle({
      value: sentryAction.value ?? '',
      teamId: payload.team?.id,
      channelId: payload.channel?.id,
      slackUserId: payload.user?.id,
    })
    if (text && payload.response_url) await postEphemeral(payload.response_url, text)
    return NextResponse.json({ ok: true })
  }

  // 작업 카드 취소 버튼 — 승인 분기보다 먼저 처리한다.
  const jobCancel = payload.actions?.find((a) => a.action_id === JOB_CANCEL_ACTION)
  if (jobCancel?.value) {
    const jobId = jobCancel.value
    // users.info·취소 잠금이 3초를 넘길 수 있어 200을 먼저 돌려주고 인가·취소·안내는 after()에서 한다.
    after(() =>
      handleJobCancel(payload, jobId).catch(async (err) => {
        console.error('[slack] 작업 취소 처리 실패:', err)
        // 200 을 이미 돌려줘 Slack 이 재전송하지 않으므로 실패를 사용자에게 알린다.
        if (payload.response_url)
          await postEphemeral(
            payload.response_url,
            '작업을 취소하지 못했어요. 잠시 뒤 취소 버튼을 다시 눌러 주세요.'
          )
      })
    )
    return NextResponse.json({ ok: true })
  }

  // Hermes 명령 승인 버튼(작업 카드) — 취소 버튼과 같이 after() 에서 처리한다.
  const jobApproval = payload.actions?.find(
    (a) => a.action_id === APPROVAL_ONCE_ACTION_ID || a.action_id === APPROVAL_DENY_ACTION_ID
  )
  if (jobApproval?.value) {
    const choice: ApprovalChoice =
      jobApproval.action_id === APPROVAL_ONCE_ACTION_ID ? 'once' : 'deny'
    const value = jobApproval.value
    after(() =>
      handleJobApproval(payload, value, choice).catch(async (err) => {
        console.error('[slack] 작업 승인 처리 실패:', err)
        if (payload.response_url)
          await postEphemeral(
            payload.response_url,
            '승인 처리에 실패했어요. 잠시 뒤 버튼을 다시 눌러 주세요.'
          )
      })
    )
    return NextResponse.json({ ok: true })
  }

  const action = payload.actions?.find(
    (a) => a.action_id === APPROVE_ACTION || a.action_id === REJECT_ACTION
  )
  if (!action?.value) return NextResponse.json({ ok: true })

  const actionId = action.value
  const decision = action.action_id === APPROVE_ACTION ? 'approve' : 'reject'

  // 액션 로드 — 없으면 조용히 200.
  const pending = await prisma.agentPendingAction.findUnique({
    where: { id: actionId },
    select: { id: true, status: true, spaceId: true, slackChannelId: true },
  })
  if (!pending) return NextResponse.json({ ok: true })

  // 테넌트 가드: 요청한 Slack workspace의 설치가 액션의 Space와 일치해야 한다.
  const teamId = payload.team?.id
  if (!teamId) return NextResponse.json({ ok: true })

  const installation = await findTeamInstallationForSpace(pending.spaceId, teamId)
  if (!installation) {
    // 이 team이 액션 Space에 설치되어 있지 않음(cross-team 위조) — 조용히 무시.
    return NextResponse.json({ ok: true })
  }

  // 원본 알림 채널에서만 결정 허용.
  if (pending.slackChannelId && payload.channel?.id !== pending.slackChannelId) {
    return NextResponse.json({ ok: true })
  }

  // 이미 결정된 액션 — Slack 연결 조회(users.info·자동 연결) 전에 끝낸다.
  if (pending.status !== 'PENDING') {
    if (payload.response_url) await postEphemeral(payload.response_url, '이미 처리된 요청입니다.')
    return NextResponse.json({ ok: true })
  }

  const slackUserId = payload.user?.id
  if (!slackUserId) return NextResponse.json({ ok: true })

  // 승인자 확인: Slack 연결된 구성원 + 역할.
  const member = await resolveSlackMember({
    spaceId: pending.spaceId,
    teamId,
    slackUserId,
    getBotToken: () => decryptBotToken(installation.botToken, installation.botTokenIv),
  })
  if (!member) {
    if (payload.response_url) {
      await postEphemeral(
        payload.response_url,
        '워크덱 구성원과 Slack 연결이 없어 승인할 수 없습니다. 관리자에게 Slack 연결을 요청하세요.'
      )
    }
    return NextResponse.json({ ok: true })
  }

  // 역할 검사(ADMIN 이상, 지출 제안 승인은 OWNER)는 approveAndExecute/rejectAction 안에서 한다.
  const outcome =
    decision === 'approve'
      ? await approveAndExecute(actionId, member.userId)
      : await rejectAction(actionId, member.userId)

  // 역할 부족·구독 만료 — 결정이 없었으므로 원본 메시지를 건드리지 않는다.
  if (outcome.status === 'FORBIDDEN' || outcome.status === 'BLOCKED') {
    if (payload.response_url) await postEphemeral(payload.response_url, outcome.message)
    return NextResponse.json({ ok: true })
  }

  await syncSlackDecision(actionId)

  // 경합 패자·이미 처리된 요청 → ephemeral 안내(원본 메시지는 sync가 최종 상태 유지).
  if (outcome.status === 'CONFLICT' && payload.response_url) {
    await postEphemeral(payload.response_url, '이미 처리된 요청입니다.')
  }
  if (outcome.status === 'EXPIRED' && payload.response_url) {
    await postEphemeral(payload.response_url, outcome.message)
  }

  return NextResponse.json({ ok: true })
}
