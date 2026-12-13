import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { buildToolContext } from '@/lib/agent/tools/run-tool'
import { roleCeilingEnabled } from '@/lib/agent/identity/principal'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'
import { runAgentLoop, type RunAgentLoopArgs } from '@/lib/agent/llm/agent-loop'
import { appendConversation } from '@/lib/agent/llm/conversation'
import { checkAndIncrementUsage, recordResponseUsage } from '@/lib/agent/llm/usage'
import { beginCall, commitResponse, endCall, settleJob } from '@/lib/agent/billing/credit-ledger'
import { downloadSlackImage, formatTurnPrompt } from './context'
import { loadMessengerAgents, requesterStillAllowed } from './gate'
import { EXECUTOR_TIMEOUT_MS, TURN_TIMEOUT_NOTICE, finishTurn, type StartedTurn } from './queue'
import { deliverJobCard } from '@/lib/agent/jobs/card'
import { deliverReply } from './reply'
import { replyTextFor, type Deadline, type ExecutorResult, type MessengerAgent } from './types'

const DEADLINE_MARGIN_MS = 10_000
/** 실행 예산: 실행기 제한과 (작업 기한 - 여유) 중 작은 쪽. 0 이하이면 시작하지 않는다. */
const budgetMs = (t: StartedTurn) =>
  Math.min(EXECUTOR_TIMEOUT_MS.workdeck, t.deadlineAt.getTime() - Date.now() - DEADLINE_MARGIN_MS)

/**
 * 프로세스 안에서 도는 workdeck 실행기. 작업 자격(turnPrincipalOf)이 외부 실행기와 같은 규칙을 쓴다.
 * 메신저 에이전트는 SpaceAgent.status 로만 게이트한다(SpaceAgentSetting.isActive 는 내장 봇 전용).
 */
export async function runWorkdeckTurn(
  t: StartedTurn,
  agent: MessengerAgent,
  botToken: string,
  /** 대화 기록은 턴이 실제로 DONE 으로 닫힐 때(취소·기한 정리가 아닐 때)만, 그 전이와 같은 트랜잭션에서 써야 해서 호출자에게 미룬다. */
  deferred: { append?: (tx: Prisma.TransactionClient) => Promise<void> } = {}
): Promise<ExecutorResult> {
  // 모델에 보이는 도구 목록을 요청자 역할에 맞추려고 시작 principal 에도 역할을 반영한다(강제는 runTool 의 재검증).
  const requesterRole = roleCeilingEnabled()
    ? ((
        await prisma.spaceMember.findUnique({
          where: { spaceId_userId: { spaceId: t.spaceId, userId: t.requesterUserId } },
          select: { role: true },
        })
      )?.role ?? null)
    : null
  const ctx = buildToolContext(
    turnPrincipalOf(
      t,
      { id: agent.id, spaceId: t.spaceId, scopes: agent.scopes },
      t.credentialId,
      requesterRole
    ),
    {}
  )

  const budget = budgetMs(t)
  if (budget <= 0) return { ok: false, error: 'deadline budget exhausted' }
  // 이미지 다운로드와 루프가 같은 예산을 나눠 쓴다.
  const signal = AbortSignal.timeout(budget)

  const usage = await checkAndIncrementUsage(t.spaceId)
  if (!usage.allowed) return { ok: true, text: usage.reason ?? '오늘 AI 응답 한도에 도달했습니다.' }

  const images: Array<{ mediaType: string; base64: string }> = []
  for (const f of t.input.files) {
    const img = await downloadSlackImage(botToken, f, signal)
    if (img) images.push({ mediaType: img.mediaType, base64: img.bytes.toString('base64') })
  }

  // 응답마다 사용량을 남긴다(루프가 중간에 실패·취소돼도 이미 낸 비용은 기록된다). 작업이 끝났으면 멈춘다.
  // 멱등 키가 있어 한 번 더 시도해도 중복 집계되지 않는다. 그래도 실패하면 던진다 — 루프가 전파해 턴이 실패(ok:false)로 끝나므로
  // 미기록 비용이 성공 턴으로 남지 않는다(라우터와 같은 방식).
  // Job 턴은 같은 트랜잭션에서 크레딧 원장도 갱신한다(commitResponse 가 recordResponseUsage 를 포함한다).
  const jobId = t.jobId
  const onUsage: NonNullable<RunAgentLoopArgs['onUsage']> = async (u) => {
    const usageInput = {
      spaceId: t.spaceId,
      idempotencyKey: `turn:${t.id}:resp:${u.index}`,
      model: u.model,
      actor: ctx.actor,
      requesterUserId: ctx.requesterUserId,
      workId: ctx.workId,
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
    }
    const record = () =>
      jobId
        ? commitResponse({ ...usageInput, jobId, turnId: t.id, index: u.index })
        : recordResponseUsage(undefined, usageInput)
    try {
      try {
        await record()
      } catch {
        await record()
      }
    } catch (err) {
      console.error(
        `[agent] 응답 사용량 기록 실패 — 턴을 실패 처리합니다 (turnId=${t.id} index=${u.index} model=${u.model} inputTokens=${u.inputTokens} outputTokens=${u.outputTokens}):`,
        err
      )
      throw err
    }
    try {
      const row = await prisma.agentTurn.findUnique({
        where: { id: t.id },
        select: { status: true },
      })
      return row?.status === 'RUNNING' ? 'continue' : 'stop'
    } catch (err) {
      console.error(`[agent] 턴 상태 조회 실패 — 턴을 중단합니다 (turnId=${t.id}):`, err)
      return 'stop'
    }
  }

  let result
  try {
    result = await runAgentLoop({
      ctx,
      userText: formatTurnPrompt(t.input),
      // 모델이 보는 맥락은 신뢰 판정을 거친 t.input 뿐이다(스레드·요청자 전체 대화를 따로 싣지 않는다).
      history: [],
      persona: agent.persona,
      model: agent.model,
      images,
      signal,
      onUsage,
      // 종료·정산 확인, 추가 예약, 호출 상태 기록을 한 트랜잭션에서 하고 그 뒤에만 모델을 부른다. 응답 없는 실패면 상태를 지운다(I7).
      beforeCall: jobId
        ? (index) => beginCall(jobId, t.id, index, Math.max(0, t.deadlineAt.getTime() - Date.now()))
        : undefined,
      afterCallError: jobId
        ? async (index) => {
            // 한 번 더 시도하고, 그래도 실패하면 jobId·index 를 남긴다(상태가 남으면 tick 의 복구 확정이 이어받는다).
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                return await endCall(jobId, index)
              } catch (e) {
                if (attempt === 1)
                  console.error(
                    `[workdeck-executor] endCall failed jobId=${jobId} index=${index}`,
                    e
                  )
              }
            }
          }
        : undefined,
    })
  } catch (err) {
    return { ok: false, error: `agent loop: ${String(err)}` }
  }

  deferred.append = (tx) =>
    appendConversation(
      {
        spaceId: t.spaceId,
        channelId: t.channelId,
        threadTs: t.threadTs,
        userText: t.input.text,
        assistantText: result.text,
        agentKey: agent.id,
      },
      tx
    )
  return { ok: true, text: result.text }
}

/** 시작된 작업 하나를 실행하고 결과 기록·답글 게시까지 한다. 스레드의 작업마다 에이전트가 다를 수 있다. */
export async function runAndFinishTurn(t: StartedTurn, deadline: Deadline): Promise<void> {
  // 답글 게시 뒤 Job 카드도 최신 상태로 갱신한다(Job 이 없는 턴은 그대로).
  const reply = async () => {
    await deliverReply(t.id, deadline)
    if (t.jobId) await deliverJobCard(t.jobId, deadline)
  }
  const fail = async (error: string) => {
    const r: ExecutorResult = { ok: false, error }
    await finishTurn(t.id, r, replyTextFor(r))
    await reply()
  }
  const agent = (await loadMessengerAgents(t.spaceId)).find((a) => a.id === t.agentId)
  if (!agent) return fail('agent missing or inactive')
  // 대기 중 허용 목록이 바뀌었을 수 있어 실행 시점에 다시 확인한다.
  if (agent.executor !== t.executor) return fail('executor mismatch')
  if (!(await requesterStillAllowed(agent, t.spaceId, t.requesterUserId)))
    return fail('requester no longer allowed')
  if (budgetMs(t) <= 0) {
    const r: ExecutorResult = { ok: false, error: 'deadline budget exhausted' }
    await finishTurn(t.id, r, TURN_TIMEOUT_NOTICE)
    await reply()
    return
  }
  const inst = await prisma.slackInstallation.findUnique({
    where: { spaceId: t.spaceId },
    select: { botToken: true, botTokenIv: true },
  })
  if (!inst) return fail('slack installation missing')

  let result: ExecutorResult
  const deferred: { append?: (tx: Prisma.TransactionClient) => Promise<void> } = {}
  try {
    result = await runWorkdeckTurn(
      t,
      agent,
      decryptBotToken(inst.botToken, inst.botTokenIv),
      deferred
    )
  } catch (e) {
    result = { ok: false, error: String(e) }
  }
  // 대화 기록은 DONE 전이와 같은 트랜잭션에서 쓴다 — 취소·기한 정리로 이미 닫힌 턴은 전이가 실패해 기록도 없고,
  // 크래시로 기록만 빠지는 일도 없으며, 다음 턴은 이 트랜잭션이 커밋된 뒤에만 시작해 읽기-쓰기 경합이 없다.
  // 기록(append)이 실패하면 전이가 롤백되므로 한 번 더 시도하고, 그래도 실패하면 기록 없이 DONE 으로 끝낸다:
  // 도구가 이미 실행된 성공한 답을 버리고 오류 답글로 바꾸는 것보다 이력 한 턴이 빠지는 쪽이 낫다(로그로 복구한다).
  // append 가 아닌 오류(P2028·연결 끊김 등)는 기록 실패로 오인하지 않고 그대로 올린다.
  const append = deferred.append
  const tracked = append
    ? async (tx: Prisma.TransactionClient) => {
        try {
          await append(tx)
        } catch (e) {
          throw new AppendError(e)
        }
      }
    : undefined
  const finish = (onFinished?: typeof tracked) =>
    finishTurn(t.id, result, replyTextFor(result), result.ok ? onFinished : undefined)
  try {
    await finish(tracked)
  } catch (e) {
    if (!(e instanceof AppendError)) throw e
    try {
      await finish(tracked)
    } catch (e2) {
      if (!(e2 instanceof AppendError)) throw e2
      console.error(
        `[agent] 대화 기록 실패 — 기록 없이 완료 처리합니다 (turnId=${t.id}, 답변 길이=${result.ok ? result.text.length : 0}):`,
        e2.cause
      )
      await finish(undefined)
    }
  }
  // 루프가 끝나 진행 중 호출이 없으니 남은 예약을 돌려준다(최선 노력 — 실패하면 jobs tick 이 정산한다).
  if (t.jobId) {
    try {
      await settleJob(t.jobId)
    } catch (e) {
      console.error(`[agent] 크레딧 정산 실패 — jobs tick 이 이어받습니다 (jobId=${t.jobId}):`, e)
    }
  }
  await reply()
}

/** finishTurn 의 onFinished(대화 기록)에서 난 오류 표지 — 다른 DB 오류와 구분한다. */
class AppendError extends Error {
  constructor(readonly cause: unknown) {
    super('conversation append failed')
  }
}
