/** @jest-environment node */
import { appendConversation, loadConversation } from '../llm/conversation'

let stored: { spaceId: string; messages: unknown } | null = null
jest.mock('@/lib/prisma', () => {
  const agentConversation = {
    findUnique: jest.fn(async () => stored),
    createMany: jest.fn(async ({ data }: { data: { spaceId: string; messages: unknown }[] }) => {
      stored ??= { spaceId: data[0].spaceId, messages: data[0].messages }
    }),
    updateMany: jest.fn(async () => {}),
    update: jest.fn(async ({ data }: { data: { spaceId: string; messages: unknown } }) => {
      stored = { spaceId: data.spaceId, messages: data.messages }
    }),
  }
  const client = {
    agentConversation,
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<void>) => fn({ agentConversation })),
  }
  // 실제 '@/lib/prisma' 처럼 빈 target + get 트랩만 있는 Proxy 로 둔다('$transaction' in prisma === false).
  const prisma = new Proxy({}, { get: (_t, k) => Reflect.get(client, k) })
  return { prisma }
})

const base = { spaceId: 'S1', channelId: 'C1', threadTs: '1.0' }

beforeEach(() => {
  stored = null
})

describe('appendConversation 트랜잭션', () => {
  it('db 인자 없이 부르면(라우터) prisma.$transaction 안에서 쓴다', async () => {
    const { prisma } = jest.requireMock('@/lib/prisma') as { prisma: { $transaction: jest.Mock } }
    prisma.$transaction.mockClear()
    await appendConversation({ ...base, userText: 'a', assistantText: 'b' })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })
})

describe('conversation agentKey', () => {
  it('내장 봇 append 뒤에도 agentKey=em 턴이 남고, 키 없는 load 는 내장 봇 턴만 돌려준다', async () => {
    await appendConversation({ ...base, userText: 'a', assistantText: 'b', agentKey: 'em' })
    await appendConversation({ ...base, userText: 'c', assistantText: 'd' })
    expect(await loadConversation('S1', 'C1', '1.0', 'em')).toEqual([
      { role: 'user', content: 'a', agentKey: 'em' },
      { role: 'assistant', content: 'b', agentKey: 'em' },
    ])
    expect(await loadConversation('S1', 'C1', '1.0')).toEqual([
      { role: 'user', content: 'c' },
      { role: 'assistant', content: 'd' },
    ])
  })

  it('키별로 20턴만 유지하고 다른 키 턴은 건드리지 않는다', async () => {
    await appendConversation({ ...base, userText: 'x', assistantText: 'y' })
    for (let i = 0; i < 15; i++)
      await appendConversation({
        ...base,
        userText: `u${i}`,
        assistantText: `a${i}`,
        agentKey: 'em',
      })
    const em = await loadConversation('S1', 'C1', '1.0', 'em')
    expect(em).toHaveLength(20)
    expect(em[0].content).toBe('u5')
    expect(await loadConversation('S1', 'C1', '1.0')).toHaveLength(2)
  })
})
