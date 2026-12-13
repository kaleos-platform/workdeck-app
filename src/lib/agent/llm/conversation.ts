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
 * 다른 Space의 행이면 그 기록 없이 새 기록으로 덮어쓴다.
 * 행을 먼저 만들고(동시 첫 발화는 skipDuplicates 로 흡수 — 실패한 INSERT 가 트랜잭션을 중단시키지 않는다) 행 잠금을 잡은 뒤
 * 읽고 쓰므로, 스레드 잠금을 쓰지 않는 경로(내장 봇 라우터)와 겹쳐도 서로의 기록을 덮지 않는다.
 * db 로 트랜잭션 클라이언트를 받으면 그 트랜잭션 안에서, 아니면 자체 트랜잭션 하나로 일어난다.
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
  const run = async (tx: Prisma.TransactionClient) => {
    const key = { channelId: args.channelId, threadTs: args.threadTs }
    await tx.agentConversation.createMany({
      data: [{ spaceId: args.spaceId, ...key, messages: [] }],
      skipDuplicates: true,
    })
    await tx.agentConversation.updateMany({ where: key, data: { updatedAt: new Date() } }) // 행 잠금
    // 원본 행을 읽어 다른 키의 턴은 그대로 두고, 이 키의 턴만 20턴으로 자른다.
    const all = await loadRaw(args.spaceId, args.channelId, args.threadTs, tx)
    const k = args.agentKey
    const tag = k ? { agentKey: k } : {}
    const added: ConversationTurn[] = [
      { role: 'user', content: args.userText, ...tag },
      { role: 'assistant', content: args.assistantText, ...tag },
    ]
    const mine = [...all.filter((t) => t.agentKey === k), ...added].slice(-MAX_TURNS)
    const next = [...all.filter((t) => t.agentKey !== k), ...mine]
    await tx.agentConversation.update({
      where: { channelId_threadTs: key },
      data: { spaceId: args.spaceId, messages: next as unknown as Prisma.InputJsonValue },
    })
  }
  // prisma 는 get 트랩만 있는 Proxy 라 `in` 이 항상 false — 함수 존재로 판별한다(tx 클라이언트엔 $transaction 이 없다).
  if (typeof (db as typeof prisma).$transaction === 'function')
    await (db as typeof prisma).$transaction(run)
  else await run(db)
}
