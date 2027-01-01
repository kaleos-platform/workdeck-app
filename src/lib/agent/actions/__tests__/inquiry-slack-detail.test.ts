/** @jest-environment node */
// inquiry.reply.send 의 Slack 승인 알림 상세 블록 — 초안 전문·수신자 마스킹·경고·3000자 한도.
const row = { current: null as Record<string, unknown> | null }
const mailbox = { current: null as { emailAddress: string } | null }
jest.mock('@/lib/prisma', () => ({
  prisma: {
    inquiryMessage: { findFirst: jest.fn(async () => row.current) },
    inquiryConversation: {
      findUnique: jest.fn(async () => ({
        spaceId: 'sp1',
        rawPurgedAt: null,
        slackChannelId: 'C1',
        slackMessageTs: '9.9',
      })),
    },
    inquirySettings: { findUnique: jest.fn(async () => null) },
    inquiryMailbox: { findFirst: jest.fn(async () => mailbox.current) },
  },
}))
jest.mock('@/lib/inquiry/pii', () => ({
  decryptInquiryContact: () => ({ name: '김철수', email: 'kim@gmail.com', phone: '010-1111-2222' }),
}))
jest.mock('@/lib/inquiry/gmail-send', () => ({
  InquirySendPreRequestError: class extends Error {},
  sendInquiryReply: jest.fn(),
}))

import { getActionDefinition } from '../registry'
import { slackDetailBlocksOf, slackThreadOf } from '../decision-policy'

const params = {
  conversationId: 'c1',
  messageId: 'm1',
  replyCycle: 0,
  bodySha256: 'a'.repeat(64),
  recipientHash: 'h',
  requiresWebReview: false,
  mailboxId: 'mb1',
}
const action = (over: Record<string, unknown> = {}) => ({
  spaceId: 'sp1',
  actionType: 'inquiry.reply.send',
  payload: { ...params, ...over },
})
const message = (bodyText: string, aiMeta: unknown = { missingInfo: [], priorRefs: [] }) => ({
  bodyText,
  aiMeta,
  conversation: {
    source: 'homepage',
    category: 'quote',
    summary: '견적 요청 <!channel>',
    form: { name: '견적 폼' },
    brand: { name: '미닝랩' },
  },
})
const textsOf = (blocks: unknown[]) =>
  (blocks as { text?: { text: string }; fields?: { text: string }[] }[]).flatMap((b) =>
    b.text ? [b.text.text] : (b.fields ?? []).map((f) => f.text)
  )

it('승인 카드는 그 대화의 「새 문의」 스레드로 달린다', async () => {
  expect(await slackThreadOf(action())).toEqual({ channelId: 'C1', ts: '9.9' })
})

it('분류·요약·마스킹된 수신자·초안 전문·이전 문의 건수를 담고 전체 이메일은 담지 않는다', async () => {
  row.current = message('안녕하세요. 견적 드립니다. <b>', {
    missingInfo: [],
    priorRefs: ['a', 'b'],
  })
  const blocks = (await slackDetailBlocksOf(action()))!
  const all = textsOf(blocks).join('\n')
  expect(all).toContain('견적 폼')
  expect(all).toContain('미닝랩')
  expect(all).toContain('homepage')
  expect(all).toContain('미닝랩 · k***@gmail.com 에게 발송')
  expect(all).not.toContain('*미닝랩')
  expect(all).not.toContain('kim@gmail.com')
  expect(all).toContain('이전 문의 2건 참고')
  expect(all).toContain('안녕하세요. 견적 드립니다. &lt;b&gt;')
  // 요약의 멘션 구문은 이스케이프
  expect(all).toContain('&lt;!channel&gt;')
  expect(all).not.toContain('<!channel>')
})

it('경고(missingInfo)를 목록으로 보여 준다', async () => {
  row.current = message('본문', { missingInfo: ['근거 없는 수치: 9만원'], priorRefs: [] })
  const all = textsOf((await slackDetailBlocksOf(action()))!).join('\n')
  expect(all).toContain('확인이 필요한 내용')
  expect(all).toContain('근거 없는 수치: 9만원')
})

it('2,800자 이하 전문은 그대로, 모든 section text 는 3000자 이하', async () => {
  const body = '가&<'.repeat(930) // 2790자 — 이스케이프하면 크게 늘어난다
  row.current = message(body)
  const blocks = (await slackDetailBlocksOf(action()))!
  for (const t of textsOf(blocks)) expect(t.length).toBeLessThanOrEqual(3000)
  const draft = textsOf(blocks).join('')
  expect(draft.split('가&amp;&lt;').length - 1).toBe(930)
  expect(draft).not.toContain('전문은 웹에서 확인')
})

it('2,800자 초과면 앞부분만 + "전문은 웹에서 확인"', async () => {
  row.current = message('가'.repeat(3000))
  const blocks = (await slackDetailBlocksOf(action({ requiresWebReview: true })))!
  const all = textsOf(blocks).join('')
  expect(all.split('가').length - 1).toBe(2800)
  expect(all).toContain('전문은 웹에서 확인')
  for (const t of textsOf(blocks)) expect(t.length).toBeLessThanOrEqual(3000)
})

it('초안을 못 찾으면 null(기본 파라미터 블록으로 폴백)', async () => {
  row.current = null
  await expect(slackDetailBlocksOf(action())).resolves.toBeNull()
})

it('정의에 slackDetailBlocks 가 있고, 다른 액션은 영향 없다', async () => {
  expect(getActionDefinition('inquiry.reply.send')!.slackDetailBlocks).toBeDefined()
  await expect(
    slackDetailBlocksOf({
      spaceId: 'sp1',
      actionType: 'finance.transaction.reclassify',
      payload: {},
    })
  ).resolves.toBeNull()
})

it('발신 메일함 주소를 보여 주고, 미연결이면 안내한다', async () => {
  row.current = message('본문')
  mailbox.current = { emailAddress: 'cs@meaninglab.kr' }
  expect(textsOf((await slackDetailBlocksOf(action()))!).join('\n')).toContain(
    'cs@meaninglab.kr 에서 발송'
  )
  mailbox.current = null
  expect(textsOf((await slackDetailBlocksOf(action()))!).join('\n')).toContain('발신 메일함 미연결')
})

it('원문이 파기된 문의는 상세 블록을 다시 만들지 않는다(기본 블록으로 폴백)', async () => {
  const m = message('초안')
  row.current = { ...m, conversation: { ...m.conversation, rawPurgedAt: new Date() } }
  expect(await slackDetailBlocksOf(action())).toBeNull()
})
