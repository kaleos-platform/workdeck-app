import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'

/**
 * Slack 스레드(channelId + threadTs) 단위 대화 세션.
 * messages는 최근 20턴만 유지(초과분은 앞에서 잘라낸다) — 컨텍스트 폭주·토큰 낭비 방지.
 */

// Anthropic messages 왕복에 넣을 최소 대화 턴. content는 문자열 텍스트만 저장한다
// (tool_use/tool_result 블록은 loop 내부에서만 쓰고, 영속 히스토리엔 최종 텍스트만 남긴다).
export interface ConversationTurn {
  role: 'user' | 'assistant'
  content: string
  /** 메신저 에이전트 id. 없으면 내장 봇 턴. */
  agentKey?: string
}

const MAX_TURNS = 20

/** 저장된 모든 턴(키 무관). 다른 Space가 쓰던 스레드의 기록은 읽지 않는다. */
async function loadRaw(
  spaceId: string,
  channelId: string,
  threadTs: string,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<ConversationTurn[]> {
  const row = await db.agentConversation.findUnique({
    where: { channelId_threadTs: { channelId, threadTs } },
    select: { spaceId: true, messages: true },
  })
  if (!row || row.spaceId !== spaceId) return []
  const raw = row.messages as unknown
  if (!Array.isArray(raw)) return []
  // 저장 형태를 신뢰하되, 방어적으로 role/content/agentKey만 추린다.
  return raw
    .filter(
      (m): m is ConversationTurn =>
        !!m &&
        typeof m === 'object' &&
        'role' in m &&
        ((m as ConversationTurn).role === 'user' || (m as ConversationTurn).role === 'assistant') &&
        'content' in m &&
        typeof (m as ConversationTurn).content === 'string'
    )
    .map((m) => ({
      role: m.role,
      content: m.content,
      ...(typeof m.agentKey === 'string' ? { agentKey: m.agentKey } : {}),
    }))
}

/**
 * 스레드의 저장된 대화 턴을 반환한다(없으면 빈 배열). agentKey 가 없으면 내장 봇 턴만,
 * 있으면 그 에이전트 턴만 돌려준다(서로의 대화를 보지 못한다).
 */
export async function loadConversation(
  spaceId: string,
  channelId: string,
  threadTs: string,
  agentKey?: string
): Promise<ConversationTurn[]> {
  const all = await loadRaw(spaceId, channelId, threadTs)
  return all.filter((t) => t.agentKey === agentKey).slice(-MAX_TURNS)
}

/**
 * 이번 사용자 발화 + 어시스턴트 응답을 스레드에 이어붙인다(최근 20턴 유지).
 * upsert로 스레드 최초 발화면 생성한다. 다른 Space의 행이면 그 기록 없이 새 기록으로 덮어쓴다.
 * db 로 트랜잭션 클라이언트를 받으면 읽기·쓰기가 그 트랜잭션 안에서 일어난다(호출자가 스레드 잠금으로 직렬화한다).
 */
export async function appendConversation(
  args: {
    spaceId: string
    channelId: string
    threadTs: string
    userText: string
    assistantText: string
    agentKey?: string
  },
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<void> {
  // 원본 행을 읽어 다른 키의 턴은 그대로 두고, 이 키의 턴만 20턴으로 자른다.
  const all = await loadRaw(args.spaceId, args.channelId, args.threadTs, db)
  const k = args.agentKey
  const tag = k ? { agentKey: k } : {}
  const added: ConversationTurn[] = [
    { role: 'user', content: args.userText, ...tag },
    { role: 'assistant', content: args.assistantText, ...tag },
  ]
  const mine = [...all.filter((t) => t.agentKey === k), ...added].slice(-MAX_TURNS)
  const next = [...all.filter((t) => t.agentKey !== k), ...mine]

  await db.agentConversation.upsert({
    where: { channelId_threadTs: { channelId: args.channelId, threadTs: args.threadTs } },
    create: {
      spaceId: args.spaceId,
      channelId: args.channelId,
      threadTs: args.threadTs,
      messages: next as unknown as Prisma.InputJsonValue,
    },
    update: {
      spaceId: args.spaceId,
      messages: next as unknown as Prisma.InputJsonValue,
    },
  })
}
