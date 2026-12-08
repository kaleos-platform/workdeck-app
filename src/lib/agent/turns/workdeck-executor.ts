import { prisma } from '@/lib/prisma'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { buildToolContext } from '@/lib/agent/tools/run-tool'
import { turnPrincipalOf } from '@/lib/agent/identity/turn-credential'
import { runAgentLoop } from '@/lib/agent/llm/agent-loop'
import { appendConversation, loadConversation } from '@/lib/agent/llm/conversation'
import { checkAndIncrementUsage, recordTokens } from '@/lib/agent/llm/usage'
import { downloadSlackImage, formatTurnPrompt } from './context'
import { loadMessengerAgents } from './gate'
import { EXECUTOR_TIMEOUT_MS, finishTurn, type StartedTurn } from './queue'
import { deliverReply } from './reply'
import { replyTextFor, type Deadline, type ExecutorResult, type MessengerAgent } from './types'

/**
 * 프로세스 안에서 도는 workdeck 실행기. 작업 자격(turnPrincipalOf)이 외부 실행기와 같은 규칙을 쓴다.
 * 메신저 에이전트는 SpaceAgent.status 로만 게이트한다(SpaceAgentSetting.isActive 는 내장 봇 전용).
 */
export async function runWorkdeckTurn(
  t: StartedTurn,
  agent: MessengerAgent,
  botToken: string
): Promise<ExecutorResult> {
  const ctx = buildToolContext(
    turnPrincipalOf(t, { id: agent.id, spaceId: t.spaceId, scopes: agent.scopes }, t.credentialId),
    {}
  )

  const usage = await checkAndIncrementUsage(t.spaceId)
  if (!usage.allowed) return { ok: true, text: usage.reason ?? '오늘 AI 응답 한도에 도달했습니다.' }

  const images: Array<{ mediaType: string; base64: string }> = []
  for (const f of t.input.files) {
    const img = await downloadSlackImage(botToken, f)
    if (img) images.push({ mediaType: img.mediaType, base64: img.bytes.toString('base64') })
  }

  // 저장 대화로 대체된 경우(historySource=stored)는 프롬프트에 이미 들어 있어 따로 싣지 않는다.
  const history =
    t.input.historySource === 'stored'
      ? []
      : await loadConversation(t.spaceId, t.channelId, t.threadTs, agent.id)

  let result
  try {
    result = await runAgentLoop({
      ctx,
      userText: formatTurnPrompt(t.input),
      history,
      persona: agent.persona,
      model: agent.model,
      images,
      signal: AbortSignal.timeout(EXECUTOR_TIMEOUT_MS.workdeck),
    })
  } catch (err) {
    return { ok: false, error: `agent loop: ${String(err)}` }
  }

  await recordTokens(t.spaceId, result.usage.inputTokens, result.usage.outputTokens, {
    model: result.model,
    actor: ctx.actor,
    requesterUserId: ctx.requesterUserId,
    workId: ctx.workId,
  })
  await appendConversation({
    spaceId: t.spaceId,
    channelId: t.channelId,
    threadTs: t.threadTs,
    userText: t.input.text,
    assistantText: result.text,
    agentKey: agent.id,
  })
  return { ok: true, text: result.text }
}

/** 시작된 작업 하나를 실행하고 결과 기록·답글 게시까지 한다. 스레드의 작업마다 에이전트가 다를 수 있다. */
export async function runAndFinishTurn(t: StartedTurn, deadline: Deadline): Promise<void> {
  const fail = async (error: string) => {
    const r: ExecutorResult = { ok: false, error }
    await finishTurn(t.id, r, replyTextFor(r))
    await deliverReply(t.id, deadline)
  }
  const agent = (await loadMessengerAgents(t.spaceId)).find((a) => a.id === t.agentId)
  if (!agent) return fail('agent missing or inactive')
  const inst = await prisma.slackInstallation.findUnique({
    where: { spaceId: t.spaceId },
    select: { botToken: true, botTokenIv: true },
  })
  if (!inst) return fail('slack installation missing')

  let result: ExecutorResult
  try {
    result = await runWorkdeckTurn(t, agent, decryptBotToken(inst.botToken, inst.botTokenIv))
  } catch (e) {
    result = { ok: false, error: String(e) }
  }
  await finishTurn(t.id, result, replyTextFor(result))
  await deliverReply(t.id, deadline)
}
