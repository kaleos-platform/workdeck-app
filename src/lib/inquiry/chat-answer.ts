/**
 * 대화형 위젯 FAQ 답변 코어 — 무인증 경로.
 * - 프롬프트에는 공개 응대 지식 항목만 넣는다(내부 항목·템플릿·서명 금지). 질문·history 는 신뢰하지 않는 데이터 블록.
 * - 판정(사전 검사·프롬프트·모델 호출·서버 재검사)은 chat-judge.ts. 여기는 DB·예산·서명·통계만 맡는다.
 * - 동의 전 개인정보(이메일·전화·주민번호 형태)가 있으면 AI 를 부르지 않는다.
 * - 질문·답변 원문은 DB·로그에 남기지 않는다. 오류는 이름만 로그.
 */
import { isSpaceOwnerWithdrawing } from '@/lib/account/withdrawn'
import { prisma } from '@/lib/prisma'
import { assertDeckWritable } from '@/lib/billing/entitlement'
import { resolveSpaceAiProvider } from '@/lib/ai/resolve'
import { INQUIRY_DECK_ID, inquiryIpHash } from '@/lib/inquiry/submit'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { FOLLOWUP_ALLOWED_PROVIDERS } from '@/lib/inquiry/followup'
import {
  assembleKnowledge,
  loadPublicKnowledgeItems,
  itemsContainingQuotes,
  recordKnowledgeUse,
} from '@/lib/inquiry/knowledge'
import {
  MONEY_PATTERN,
  PRICE_WORD_RE,
  precheckQuestion,
  buildChatPrompt,
  callFaqModel,
  judgeVerdict,
} from '@/lib/inquiry/chat-judge'
import { signFaqTurn } from '@/lib/inquiry/chat-sign'
import { incrementChatStat } from '@/lib/inquiry/chat-stats'
import type { PublicChatAnswer } from '@/lib/validations/inquiry'

export const CHAT_FAQ_FORM_DAILY_CAP = 300
export const CHAT_FAQ_SPACE_DAILY_CAP = 500
export const CHAT_FAQ_IP_1HOUR = 20

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export type IntakeReason =
  | 'promise'
  | 'unknown'
  | 'low_confidence'
  | 'unavailable'
  | 'pii'
  | 'policy'
export type ChatAnswerResult =
  | { ok: true; kind: 'answer'; text: string; sig: string }
  | { ok: true; kind: 'intake'; reason: IntakeReason }
  | { ok: false; reason: 'NOT_FOUND' | 'RATE_LIMITED' }

const intake = (reason: IntakeReason): ChatAnswerResult => ({ ok: true, kind: 'intake', reason })

type Reservation = 'OK' | 'IP_LIMIT' | 'BUDGET'

async function reserve(
  form: { id: string; spaceId: string },
  ipHash: string,
  nowMs: number
): Promise<Reservation> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`inquiry-chat-faq:${form.spaceId}`}))`
    const ipCount = await tx.inquiryFollowupLog.count({
      where: {
        formId: form.id,
        ipHash,
        kind: 'FAQ',
        createdAt: { gte: new Date(nowMs - HOUR_MS) },
      },
    })
    if (ipCount >= CHAT_FAQ_IP_1HOUR) return 'IP_LIMIT' as const
    const since = { gte: new Date(nowMs - DAY_MS) }
    const [spaceDay, formDay] = await Promise.all([
      tx.inquiryFollowupLog.count({
        where: { spaceId: form.spaceId, kind: 'FAQ', createdAt: since },
      }),
      tx.inquiryFollowupLog.count({ where: { formId: form.id, kind: 'FAQ', createdAt: since } }),
    ])
    if (spaceDay >= CHAT_FAQ_SPACE_DAILY_CAP || formDay >= CHAT_FAQ_FORM_DAILY_CAP) {
      return 'BUDGET' as const
    }
    await tx.inquiryFollowupLog.create({
      data: {
        spaceId: form.spaceId,
        formId: form.id,
        ipHash,
        kind: 'FAQ',
        createdAt: new Date(nowMs),
      },
    })
    return 'OK' as const
  })
}

export async function answerChatQuestion(args: {
  formUuid: string
  input: PublicChatAnswer
  headers: Pick<Headers, 'get'>
  now?: Date
}): Promise<ChatAnswerResult> {
  const now = args.now ?? new Date()
  const nowMs = now.getTime()
  const { question, chatId } = args.input
  const history = args.input.history ?? []

  const form = await prisma.inquiryForm.findUnique({
    where: { uuid: args.formUuid },
    select: { id: true, spaceId: true, brandId: true, isActive: true },
  })
  if (!form || !form.isActive) return { ok: false, reason: 'NOT_FOUND' }
  const instance = await prisma.deckInstance.findUnique({
    where: { spaceId_deckAppId: { spaceId: form.spaceId, deckAppId: INQUIRY_DECK_ID } },
    select: { isActive: true },
  })
  // 덱이 꺼졌거나 소유자 전원이 탈퇴 신청한 공간은 접수하지 않는다
  if (!instance?.isActive || (await isSpaceOwnerWithdrawing(form.spaceId)))
    return { ok: false, reason: 'NOT_FOUND' }

  const pre = precheckQuestion({ question, history, hasPricedItem: true })
  if (pre) return intake(pre.reason)

  if (PRICE_WORD_RE.test(question)) {
    // 본문은 예약 후에만 읽고, 가격 없는 FAQ는 기존처럼 예산을 사용하지 않는다.
    const [row] = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM "InquiryKnowledgeItem"
      WHERE "spaceId" = ${form.spaceId} AND "visibility" = 'PUBLIC'
        AND ("brandId" IS NULL OR "brandId" = ${form.brandId})
        AND "answer" ~ ${MONEY_PATTERN}
    `
    const hasPricedItem = !!row && row.count !== BigInt(0)
    const priceBlock = precheckQuestion({ question, history, hasPricedItem })
    if (priceBlock) return intake(priceBlock.reason)
  }

  if (!(await getInquirySettings(form.spaceId)).aiEnabled) return intake('unavailable')
  if (await assertDeckWritable(form.spaceId, INQUIRY_DECK_ID)) return intake('unavailable')
  try {
    const { provider } = await resolveSpaceAiProvider(form.spaceId)
    if (!FOLLOWUP_ALLOWED_PROVIDERS.includes(provider.name)) return intake('unavailable')
  } catch {
    return intake('unavailable')
  }

  // 공개 FAQ가 없으면 예산을 쓰지 않고, 한도 초과일 때는 답변 본문을 읽지 않는다.
  const faqCount = await prisma.inquiryKnowledgeItem.count({
    where: {
      spaceId: form.spaceId,
      visibility: 'PUBLIC',
      ...(form.brandId
        ? { OR: [{ brandId: form.brandId }, { brandId: null }] }
        : { brandId: null }),
    },
  })
  if (!faqCount) return intake('unavailable')

  const reservation = await reserve(form, inquiryIpHash(args.headers), nowMs)
  if (reservation === 'IP_LIMIT') return { ok: false, reason: 'RATE_LIMITED' }
  if (reservation === 'BUDGET') return intake('unavailable')

  const items = await loadPublicKnowledgeItems(form.spaceId, form.brandId)
  const faqMd = assembleKnowledge(items).trim()
  if (!faqMd) return intake('unavailable')

  const called = await callFaqModel(form.spaceId, buildChatPrompt(faqMd, question, history))
  if (!called.ok) return intake(called.error === 'parse' ? 'unknown' : 'unavailable')
  let judged: ReturnType<typeof judgeVerdict>
  let sig = ''
  try {
    judged = judgeVerdict(called.verdict, faqMd, question, items)
    if (judged.kind === 'answer')
      sig = signFaqTurn(args.formUuid, chatId, question, judged.text, nowMs)
  } catch (err) {
    console.error('[inquiry-chat-faq] 판정·서명 실패', {
      reason: err instanceof Error ? err.name : 'unknown',
    })
    return intake('unavailable')
  }
  if (judged.kind === 'intake') return intake(judged.reason)

  await incrementChatStat({ formId: form.id, spaceId: form.spaceId, field: 'faqAnswered', now })
  await recordKnowledgeUse(itemsContainingQuotes(items, judged.quotes), now)
  return { ok: true, kind: 'answer', text: judged.text, sig }
}
