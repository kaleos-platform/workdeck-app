/** @jest-environment node */
import { NextRequest } from 'next/server'
import { PUT } from '../route'

jest.mock('@/lib/api-helpers', () => ({
  ...jest.requireActual('@/lib/api-helpers'),
  resolveDeckContext: async () => ({ user: { id: 'u1' }, space: { id: 's1' }, role: 'ADMIN' }),
}))
jest.mock('@/lib/sc/brand-profile', () => ({ isSpaceBrand: async () => true }))
const tx = {
  $queryRaw: jest.fn(),
  inquiryMailbox: { findFirst: jest.fn() },
  inquiryBrandSetting: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
}
const p = { $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)) }
jest.mock('@/lib/prisma', () => ({
  get prisma() {
    return p
  },
}))

const put = (body: unknown) =>
  PUT(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify(body) }))
const saved = { id: 'bs1', brandId: null, mailboxId: 'mb1', requiredInfo: [] }

beforeEach(() => {
  jest.clearAllMocks()
  tx.inquiryBrandSetting.findFirst.mockResolvedValue({ id: 'bs1', requiredInfo: [] })
  tx.inquiryBrandSetting.update.mockResolvedValue(saved)
})

it('이 Space 메일함이면 shared 락 안에서 확인하고 mailboxId 를 저장', async () => {
  tx.inquiryMailbox.findFirst.mockResolvedValue({ id: 'mb1' })
  const res = await put({ brandId: null, mailboxId: 'mb1' })
  expect(res!.status).toBe(200)
  expect(tx.inquiryMailbox.findFirst).toHaveBeenCalledWith({
    where: { id: 'mb1', spaceId: 's1' },
    select: { id: true },
  })
  const sql = (tx.$queryRaw.mock.calls.map((c) => (c[0] as string[]).join('?')) as string[]).join()
  expect(sql).toContain('pg_advisory_xact_lock_shared')
  expect(tx.inquiryBrandSetting.update.mock.calls[0][0].data).toMatchObject({ mailboxId: 'mb1' })
})

it('다른 Space 의 메일함은 404·저장 없음', async () => {
  tx.inquiryMailbox.findFirst.mockResolvedValue(null)
  const res = await put({ brandId: null, mailboxId: 'mb-other' })
  expect(res!.status).toBe(404)
  expect(tx.inquiryBrandSetting.update).not.toHaveBeenCalled()
  expect(tx.inquiryBrandSetting.create).not.toHaveBeenCalled()
})

it('null 은 해제, 생략하면 변경 없음', async () => {
  await put({ brandId: null, mailboxId: null })
  expect(tx.inquiryBrandSetting.update.mock.calls[0][0].data).toMatchObject({ mailboxId: null })
  expect(tx.inquiryMailbox.findFirst).not.toHaveBeenCalled()
  tx.inquiryBrandSetting.update.mockClear()
  await put({ brandId: null, signatureMd: 'x' })
  expect(tx.inquiryBrandSetting.update.mock.calls[0][0].data).not.toHaveProperty('mailboxId')
})

it.each(['publicFaqMd', 'knowledgeMd'])(
  '옛 입력 %s 는 400 으로 거부하고 저장하지 않는다',
  async (key) => {
    const res = await put({ brandId: null, [key]: '내용' })
    expect(res!.status).toBe(400)
    expect(await res!.json()).toMatchObject({ message: expect.stringContaining('응대 지식 화면') })
    expect(p.$transaction).not.toHaveBeenCalled()
  }
)

describe('워크덱 기본 발송(replyVia)', () => {
  const save = { ...process.env }
  const enable = () => {
    process.env.INQUIRY_REPLY_FROM_ADDRESS = 'reply@reply.workdeck.work'
    process.env.RESEND_API_KEY = 're_x'
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 's1'
  }
  afterEach(() => {
    process.env = { ...save }
  })

  it('env 가 없으면(꺼짐) 기본 발송을 고를 수 없다 — 409 준비 중, 저장 없음', async () => {
    const res = await put({ brandId: null, replyVia: 'workdeck', mailboxId: null })
    expect(res!.status).toBe(409)
    expect(tx.inquiryBrandSetting.update).not.toHaveBeenCalled()
    expect(tx.inquiryBrandSetting.create).not.toHaveBeenCalled()
  })

  it('이미 기본 발송이 선택된 상태에서 기능이 꺼져도 다른 칸 저장·같은 값 재전송은 막지 않는다', async () => {
    tx.inquiryBrandSetting.findFirst.mockResolvedValue({
      id: 'bs1',
      requiredInfo: [],
      replyVia: 'workdeck',
    })
    expect((await put({ brandId: null, signatureMd: '새 서명' }))!.status).toBe(200)
    expect((await put({ brandId: null, replyVia: 'workdeck', mailboxId: null }))!.status).toBe(200)
  })

  it('허용 목록 밖 Space 도 409', async () => {
    enable()
    process.env.INQUIRY_WORKDECK_SEND_SPACES = 'other'
    expect((await put({ brandId: null, replyVia: 'workdeck', mailboxId: null }))!.status).toBe(409)
  })

  it('켜져 있으면 replyVia=workdeck 저장 + mailboxId 를 비운다', async () => {
    enable()
    const res = await put({ brandId: null, replyVia: 'workdeck', mailboxId: null })
    expect(res!.status).toBe(200)
    expect(tx.inquiryBrandSetting.update.mock.calls[0][0].data).toMatchObject({
      replyVia: 'workdeck',
      mailboxId: null,
    })
  })

  it('메일함과 기본 발송을 함께 고르면 400', async () => {
    enable()
    expect((await put({ brandId: null, replyVia: 'workdeck', mailboxId: 'mb1' }))!.status).toBe(400)
  })

  it('Gmail 메일함을 고르면 replyVia 가 해제된다', async () => {
    tx.inquiryMailbox.findFirst.mockResolvedValue({ id: 'mb1' })
    await put({ brandId: null, mailboxId: 'mb1' })
    expect(tx.inquiryBrandSetting.update.mock.calls[0][0].data).toMatchObject({
      mailboxId: 'mb1',
      replyVia: null,
    })
  })
})
