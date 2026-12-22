import type { Scope } from '@/lib/agent/identity/principal'

export type ExecutorKind = 'workdeck' | 'hermes'

export interface MessengerAgent {
  id: string
  name: string
  callWord: string | null
  executor: ExecutorKind
  persona: string | null
  model: string | null
  iconUrl: string | null
  restrictMembers: boolean
  allowedUserIds: string[]
  scopes: Scope[]
}

export interface TurnHistoryMessage {
  slackUserId: string | null
  author: string | null
  text: string
  ts: string
  isBot: boolean
  /** Slack bot_id — username 을 덮어쓴 봇 글은 user 없이 이것만 온다. */
  botId?: string | null
  edited: boolean
}

export interface TurnFile {
  id: string
  name: string
  mimetype: string
  size: number
  url: string
}

export interface TurnInput {
  text: string
  history: TurnHistoryMessage[]
  historySource: 'none' | 'thread' | 'unavailable' | 'stored'
  files: TurnFile[]
  notes: string[]
}

/** 실행기 공통 계약(승인 대기는 ok:true 안내 문구). */
export type ExecutorResult = { ok: true; text: string } | { ok: false; error: string }

export interface Deadline {
  endsAt: number
}
export const remainingMs = (d: Deadline) => d.endsAt - Date.now()

/** 사용자에게 보이는 답글. 실패 시 내부 오류(r.error)는 노출하지 않는다. */
export function replyTextFor(r: ExecutorResult): string {
  return r.ok ? r.text : '죄송해요, 지금은 답변을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.'
}

/** 요청자가 에이전트를 쓸 권한이 없을 때 공개 스레드에 남기는 안내. */
export const NOT_ALLOWED =
  '이 에이전트를 사용할 권한이 없어요. 워크스페이스 관리자에게 문의해 주세요.'

export const CREDIT_EXHAUSTED =
  '이번 달 에이전트 크레딧을 모두 썼습니다. 워크스페이스 관리자에게 문의해 주세요.'

/** 가격표·설정이 없어 크레딧을 계산할 수 없을 때(price·config) 요청자에게 보이는 안내. */
export const CREDIT_NOT_CONFIGURED =
  '에이전트 크레딧이 아직 설정되지 않았어요. 워크스페이스 관리자에게 문의해 주세요.'

/** 채널 최상위 호출은 thread_ts 가 없으므로 그 메시지 ts 를 스레드 키로 쓴다. */
export const turnThreadTs = (ev: { ts: string; threadTs?: string | null }) => ev.threadTs ?? ev.ts
