/** 답변 테스트 결과 코드 → 화면 문구와 고칠 방법(계획 H). 클라이언트 안전(타입만 서버에서 가져온다). */
import { INQUIRY_SETTINGS_PATH, SETTINGS_AI_PATH, SETTINGS_BILLING_PATH } from '@/lib/deck-routes'
import type { KnowledgeTestResult } from '@/lib/inquiry/knowledge-test'

type Handoff = Extract<KnowledgeTestResult, { kind: 'handoff' }>
type ErrorCode = Extract<KnowledgeTestResult, { kind: 'error' }>['code']
type Copy = { message: string; fix?: string; href?: string; linkLabel?: string }

const PROMISE_FIX =
  '견적·할인·납기·배송일·출고일·재고·계약·보장·환불 가능이 답에 들어가면 늘 담당자에게 넘어가요'
const QUOTE_SHORT: Copy = {
  message: '근거 문장이 너무 짧아요(10자 미만)',
  fix: '단어만 쓰지 말고 문장을 완성해 주세요',
}
const questionPromise = (word?: string): Copy => ({
  message: `${word ? `「${word}」처럼 ` : ''}약속이 필요한 질문은 바로 담당자에게 넘어가요`,
  fix: '응대 지식으로 바꿀 수 없어요',
})

const HANDOFF: Record<Handoff['detail'], (word?: string) => Copy> = {
  not_answerable: () => ({
    message: '응대 지식에 이 질문의 답이 없어요',
    fix: '이 주제를 다루는 항목을 만들거나 안내 내용에 더해 주세요',
  }),
  low_confidence: () => ({
    message: '답은 찾았지만 AI가 확신하지 못했어요',
    fix: '경우를 나눠 완성된 문장으로 써 주세요',
  }),
  no_answer_or_quote: () => ({
    message: 'AI가 근거 문장을 고르지 못했어요',
    fix: '한 문장에 사실 하나씩 써 주세요',
  }),
  quote_short: () => QUOTE_SHORT,
  money_quote_short: () => QUOTE_SHORT,
  quote_not_found: () => ({
    message: 'AI가 응대 지식에 없는 문장을 근거로 들었어요',
    fix: '질문에 쓰는 말과 같은 말로 써 주세요',
  }),
  answer_too_long: () => ({
    message: '답이 600자를 넘어요',
    fix: '주제를 나누거나 안내 내용을 줄여 주세요. 금액이 있는 항목은 답에 항목 전체가 들어가요',
  }),
  answer_promise_word: (word) => ({
    message: `답에 「${word ?? ''}」이(가) 들어 있어 담당자에게 넘겨요`,
    fix: PROMISE_FIX,
  }),
  price_without_amount: () => ({
    message: '가격 이야기는 있는데 금액이 없어요',
    fix: '정확한 금액을 「원」까지 써 주세요',
  }),
  money_not_single_item: () => ({
    message: '답의 금액이 응대 지식 한 항목에 그대로 있지 않아요',
    fix: '금액은 한 항목에만, 짧게 따로 써 주세요',
  }),
  unsupported_link: () => ({
    message: '답에 응대 지식에 없는 링크가 있어요',
    fix: '링크를 안내 내용에 정확히 적어 주세요',
  }),
  unsupported_figure: () => ({
    message: '답의 숫자가 응대 지식에 없어요',
    fix: '숫자를 안내 내용에 정확히 적어 주세요',
  }),
  pii: () => ({ message: '질문에 이메일·전화번호가 있으면 AI가 답하지 않아요' }),
  question_promise_word: questionPromise,
  question_money: questionPromise,
  price_no_item: () => ({
    message: '금액이 적힌 공개 항목이 없어 가격 질문은 담당자에게 넘어가요',
    fix: '가격 항목을 만들어 주세요',
  }),
  ai_off: () => ({
    message: '고객 대화창 자동 답변이 꺼져 있어요',
    href: INQUIRY_SETTINGS_PATH,
    linkLabel: '응대 설정',
  }),
  provider_not_allowed: () => ({
    message: '지금 AI 설정으로는 자동 답변을 쓰지 않아요',
    href: SETTINGS_AI_PATH,
    linkLabel: 'AI 설정',
  }),
  no_public_items: () => ({ message: '공개 항목이 없어요' }),
  deck_locked: () => ({
    message: '구독이 끝나 지금은 자동 답변이 멈춰 있어요',
    href: SETTINGS_BILLING_PATH,
    linkLabel: '구독 화면',
  }),
}

export const handoffCopy = (r: Pick<Handoff, 'detail' | 'word'>): Copy => HANDOFF[r.detail](r.word)

export const MODEL_PROMISE_NOTE = 'AI가 약속이 필요한 질문으로 봤어요'

const AI_ERROR = 'AI 응답이 늦거나 형식이 맞지 않았어요. 다시 테스트해 주세요'
const ERROR: Record<ErrorCode, string> = {
  timeout: AI_ERROR,
  provider: AI_ERROR,
  parse: AI_ERROR,
  rate_limited_minute: '테스트를 너무 자주 했어요. 1분 뒤 다시 해 주세요',
  rate_limited_day: '오늘 이 공간의 테스트 횟수(200회)를 다 썼어요. 내일 다시 해 주세요',
}
export const errorCopy = (code: ErrorCode): string => ERROR[code]

/** 지식을 고쳐도 바뀌지 않는 사전 검사 사유 — 항목 보강을 권하지 않는다 */
export const isUnfixable = (detail: Handoff['detail']): boolean =>
  ['pii', 'question_promise_word', 'question_money'].includes(detail)

/** 설정·구독에 막힌 사유 — 항목을 고쳐도 풀리지 않아 항목 보강만 숨긴다(답변 추가는 남긴다) */
export const isSettingsBlocked = (detail: Handoff['detail']): boolean =>
  ['ai_off', 'deck_locked', 'provider_not_allowed'].includes(detail)
