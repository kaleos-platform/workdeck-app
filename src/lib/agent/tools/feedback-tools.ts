import { z } from 'zod'
import { after } from 'next/server'
import { appInquiryFormId } from '@/lib/inquiry/app-form'
import { prisma } from '@/lib/prisma'
import { submitTrustedInquiry } from '@/lib/inquiry/submit'
import { runTriageAfterSubmit } from '@/lib/inquiry/ai-triage'
import { ToolUserError } from './errors'
import type { ToolDefinition } from './types'

const DAILY_LIMIT = 10
const DAY_MS = 86_400_000
// REVIEW 는 사람만 쓰던 유형이라 도구에서 받지 않는다. 문의 분류(category)로 그대로 넘긴다.
const FEEDBACK_TYPES = ['FEATURE', 'BUG', 'QUESTION', 'OTHER'] as const
// query·fragment 는 민감할 수 있어 잘라낸 뒤 검사한다.
const pagePathSchema = z
  .string()
  .transform((v) => v.split(/[?#]/)[0])
  .pipe(z.string().startsWith('/').max(500))
const NO_REAL_DATA = '실제 주문번호·고객 정보·매출 수치는 쓰지 마세요.'

/**
 * Workdeck 제품 의견 접수 — 「워크덱」 Space 문의 덱으로 접수한다(문의 대상 설정이 없으면 오류).
 * Workdeck 안에서 끝나는 쓰기라 승인 큐를 거치지 않는다(sc_request_post 와 같은 예외).
 * 요청자는 어디에도 기록하지 않는다(ignoreRequester) — 호출자가 넣는 Slack ID 는 위조 가능하다.
 */
export const feedbackSubmitTool: ToolDefinition = {
  name: 'feedback_submit',
  description: `Workdeck 제품에 대한 의견(기능 제안·오류·문의)을 Kaleos 에 접수합니다. 처리 여부·일정은 보장되지 않고 결과 알림도 없습니다. 최근 24시간 동안 최대 ${DAILY_LIMIT}건(작업 공간 단위). ${NO_REAL_DATA}`,
  inputSchema: {
    type: z
      .enum(FEEDBACK_TYPES)
      .describe('FEATURE 기능 제안 / BUG 오류 / QUESTION 문의 / OTHER 기타'),
    feature: z.string().trim().min(1).max(100).describe(`관련 기능·화면 이름. ${NO_REAL_DATA}`),
    steps: z.string().trim().min(1).max(2000).describe(`재현 방법 또는 상황. ${NO_REAL_DATA}`),
    expected: z.string().trim().min(1).max(1000).describe(`기대한 동작. ${NO_REAL_DATA}`),
    actual: z.string().trim().min(1).max(1000).describe(`실제 동작. ${NO_REAL_DATA}`),
    pagePath: pagePathSchema.optional().describe('보던 화면 경로(/로 시작, query 제외)'),
  },
  mode: 'write',
  directWrite: true,
  scope: 'feedback:write',
  ignoreRequester: true,
  async execute(ctx, params) {
    // 잠금을 잡기 전에 행위자부터 거른다.
    if (ctx.actor.type !== 'agent' && ctx.actor.type !== 'integration') {
      throw new ToolUserError('feedback_submit 은 에이전트·연동 계정만 사용할 수 있습니다')
    }
    const agentId = ctx.actor.id
    const spaceId = ctx.spaceId
    const type = params.type as (typeof FEEDBACK_TYPES)[number]
    const pagePath = (params.pagePath as string | undefined) ?? null
    const body = `기능: ${params.feature}\n재현: ${params.steps}\n기대: ${params.expected}\n실제: ${params.actual}`

    const targetSpaceId = process.env.WORKDECK_INQUIRY_SPACE_ID
    const formUuid = appInquiryFormId()
    if (!targetSpaceId || !formUuid) throw new ToolUserError('의견 접수가 설정되지 않았습니다')

    const agent = await prisma.spaceAgent.findUnique({
      where: { id: agentId },
      select: { name: true },
    })
    if (!agent) throw new ToolUserError('에이전트를 찾을 수 없습니다')
    const agentLabel = agent.name.trim() || '에이전트'
    // 저장 전에 읽는다 — 커밋 뒤 조회가 실패하면 저장됐는데 오류로 보여 재시도·중복 접수가 난다.
    const space = await prisma.space.findUnique({ where: { id: spaceId }, select: { name: true } })

    const owner = await prisma.spaceMember.findFirst({
      where: { spaceId, role: 'OWNER' },
      orderBy: { createdAt: 'asc' },
      select: { user: { select: { name: true, email: true } } },
    })
    if (!owner) throw new ToolUserError('작업 공간 소유자를 찾을 수 없습니다')
    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('feedback:' || ${spaceId}))`
        const now = new Date()
        const used = await tx.inquiryConversation.count({
          where: {
            source: 'agent',
            requesterSpaceId: spaceId,
            createdAt: { gt: new Date(now.getTime() - DAY_MS) },
          },
        })
        if (used >= DAILY_LIMIT) {
          throw new ToolUserError(
            `의견 접수는 작업 공간당 최근 24시간 동안 ${DAILY_LIMIT}건까지입니다. 나중에 다시 시도해 주세요`
          )
        }
        return submitTrustedInquiry(tx, {
          formUuid,
          expectedSpaceId: targetSpaceId,
          name: owner.user.name?.trim() || owner.user.email.split('@')[0],
          email: owner.user.email,
          body: `[에이전트 ${agentLabel} 제보]\n${pagePath ? `화면: ${pagePath}\n` : ''}${body}`,
          category: type,
          context: { account: space?.name ?? spaceId, accountId: spaceId },
          requesterSpaceId: spaceId,
          now,
        })
      },
      { maxWait: 10_000, timeout: 10_000 }
    )
    if (!result.ok) {
      throw new ToolUserError(
        result.reason === 'INVALID' ? result.message : `문의 접수 실패: ${result.reason}`
      )
    }
    after(() => runTriageAfterSubmit(result.conversationId))
    return { id: result.conversationId, status: 'NEW' as const }
  },
}

export const feedbackTools: ToolDefinition[] = [feedbackSubmitTool]
