/**
 * 저장 전 답변 테스트 — 위젯(answerChatQuestion)과 같은 판정을 같은 순서로 돌린다.
 * DB 쓰기는 요청 예약 1건뿐(대화·통계·사용 횟수·위젯 예산 없음). 질문·답변 원문은 로그에 남기지 않는다.
 */
import { resolveSpaceAiProvider } from '@/lib/ai/resolve'
import { assertDeckWritable } from '@/lib/billing/entitlement'
import { INQUIRY_DECK_ID } from '@/lib/inquiry/submit'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { FOLLOWUP_ALLOWED_PROVIDERS } from '@/lib/inquiry/followup'
import {
  assembleKnowledge,
  itemsContainingQuotes,
  type KnowledgeItemLite,
} from '@/lib/inquiry/knowledge'
import { DRAFT_ITEM_ID, knowledgeSnapshotHash } from '@/lib/inquiry/knowledge-draft'
import {
  MONEY_PATTERN,
  precheckQuestion,
  buildChatPrompt,
  callFaqModel,
  judgeVerdict,
  type Judgement,
} from '@/lib/inquiry/chat-judge'
import { reserveKnowledgeTest } from '@/lib/inquiry/knowledge-test-rate'

type Intake = Extract<Judgement, { kind: 'intake' }>
type UnavailableDetail = 'ai_off' | 'deck_locked' | 'provider_not_allowed' | 'no_public_items'

export type KnowledgeTestQuote = {
  text: string
  itemId: string | null
  itemTitle: string | null
  isDraft: boolean
}

export type KnowledgeTestResult = { snapshotHash: string } & (
  | { kind: 'answer'; text: string; quotes: KnowledgeTestQuote[] }
  | {
      kind: 'handoff'
      reason: Intake['reason'] | 'pii' | 'unavailable'
      detail:
        | Intake['detail']
        | 'pii'
        | 'question_promise_word'
        | 'question_money'
        | 'price_no_item'
        | UnavailableDetail
      word?: string
      modelPromise?: true
      candidateItemIds: string[]
    }
  | {
      kind: 'error'
      code: 'timeout' | 'parse' | 'provider' | 'rate_limited_minute' | 'rate_limited_day'
    }
)

export async function providerAllowed(spaceId: string): Promise<boolean> {
  try {
    const { provider } = await resolveSpaceAiProvider(spaceId)
    return FOLLOWUP_ALLOWED_PROVIDERS.includes(provider.name)
  } catch {
    return false
  }
}

export async function runKnowledgeTest(args: {
  spaceId: string
  userId: string
  question: string
  /** 초안을 반영한 유효 범위 — draft.brandId ?? 요청 범위 */
  scopeBrandId: string | null
  /** 초안 반영 뒤, 위젯 순서의 공개 항목 */
  items: KnowledgeItemLite[]
  hasDraft: boolean
  /** 초안 항목 id (수정이면 editingId, 새 항목이면 DRAFT_ITEM_ID) */
  draftItemId?: string
}): Promise<KnowledgeTestResult> {
  const { spaceId, userId, question, items } = args
  const snapshotHash = knowledgeSnapshotHash(question, args.scopeBrandId, items)
  const handoff = (
    h: Omit<
      Extract<KnowledgeTestResult, { kind: 'handoff' }>,
      'kind' | 'snapshotHash' | 'candidateItemIds'
    >,
    candidateItemIds: string[] = []
  ): KnowledgeTestResult => ({ kind: 'handoff', ...h, candidateItemIds, snapshotHash })
  const unavailable = (detail: UnavailableDetail) => handoff({ reason: 'unavailable', detail })

  const money = new RegExp(MONEY_PATTERN)
  const pre = precheckQuestion({
    question,
    history: [],
    hasPricedItem: items.some((i) => money.test(i.answer)),
  })
  if (pre) return handoff(pre)
  if (!(await getInquirySettings(spaceId)).aiEnabled) return unavailable('ai_off')
  if (await assertDeckWritable(spaceId, INQUIRY_DECK_ID)) return unavailable('deck_locked')
  if (!(await providerAllowed(spaceId))) return unavailable('provider_not_allowed')
  const faqMd = assembleKnowledge(items).trim()
  if (!faqMd) return unavailable('no_public_items')

  const reservation = await reserveKnowledgeTest(spaceId, userId)
  if (reservation !== 'ok') return { kind: 'error', code: reservation, snapshotHash }

  const called = await callFaqModel(spaceId, buildChatPrompt(faqMd, question, []), {
    actor: { type: 'user', id: userId },
    workId: 'inquiry',
    requesterUserId: userId,
  })
  if (!called.ok) return { kind: 'error', code: called.error, snapshotHash }

  let judged: Judgement
  try {
    judged = judgeVerdict(called.verdict, faqMd, question, items)
  } catch (err) {
    console.error('[inquiry-knowledge-test] 판정 실패', {
      reason: err instanceof Error ? err.name : 'unknown',
    })
    return { kind: 'error', code: 'provider', snapshotHash }
  }
  if (judged.kind === 'intake') {
    const { reason, detail, word, modelPromise, quotes } = judged
    const candidates = itemsContainingQuotes(items, quotes).filter((id) => id !== DRAFT_ITEM_ID)
    return handoff({ reason, detail, word, modelPromise }, candidates)
  }
  // 여러 항목에 든 quote 는 이번 quote 를 가장 많이 담은 항목의 것으로 본다
  const hits = judged.quotes.map((q) => itemsContainingQuotes(items, [q]))
  const score = (id: string) => hits.filter((ids) => ids.includes(id)).length
  const quotes = judged.quotes.map((text, n) => {
    const itemId = [...hits[n]!].sort((a, b) => score(b) - score(a))[0] ?? null
    return {
      text,
      itemId,
      itemTitle: items.find((i) => i.id === itemId)?.question ?? null,
      isDraft: args.hasDraft && itemId === args.draftItemId,
    }
  })
  return { kind: 'answer', text: judged.text, quotes, snapshotHash }
}
