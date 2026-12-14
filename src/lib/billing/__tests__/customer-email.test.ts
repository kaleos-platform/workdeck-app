/** @jest-environment node */
import { prisma } from '@/lib/prisma'
import { billingCustomerEmail } from '../customer-email'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    spaceSubscription: { findUnique: jest.fn() },
    spaceMember: { findMany: jest.fn() },
  },
}))

const mock = prisma as unknown as {
  spaceSubscription: { findUnique: jest.Mock }
  spaceMember: { findMany: jest.Mock }
}

const owners = (...emails: string[]) => emails.map((email) => ({ user: { email } }))

beforeEach(() => {
  jest.clearAllMocks()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  mock.spaceSubscription.findUnique.mockResolvedValue({ spaceId: 's1' })
})

test('OWNER 가 1명이면 그 이메일', async () => {
  mock.spaceMember.findMany.mockResolvedValue(owners('owner@example.com'))
  await expect(billingCustomerEmail('ck1')).resolves.toBe('owner@example.com')
  expect(mock.spaceMember.findMany.mock.calls[0][0].where).toEqual({ spaceId: 's1', role: 'OWNER' })
})

test('구독 없음 → undefined', async () => {
  mock.spaceSubscription.findUnique.mockResolvedValue(null)
  await expect(billingCustomerEmail('ck1')).resolves.toBeUndefined()
})

test('OWNER 여러 명이면 임의 선택하지 않음', async () => {
  mock.spaceMember.findMany.mockResolvedValue(owners('a@example.com', 'b@example.com'))
  await expect(billingCustomerEmail('ck1')).resolves.toBeUndefined()
})

test('토스 제한(100자)·형식 위반 이메일은 넣지 않음', async () => {
  mock.spaceMember.findMany.mockResolvedValue(owners(`${'a'.repeat(95)}@example.com`))
  await expect(billingCustomerEmail('ck1')).resolves.toBeUndefined()
  mock.spaceMember.findMany.mockResolvedValue(owners('not-an-email'))
  await expect(billingCustomerEmail('ck1')).resolves.toBeUndefined()
})

test('DB 예외 → undefined (결제를 막지 않음)', async () => {
  mock.spaceSubscription.findUnique.mockRejectedValue(new Error('db down'))
  await expect(billingCustomerEmail('ck1')).resolves.toBeUndefined()
})

test('조회가 시간 제한을 넘으면 undefined', async () => {
  jest.useFakeTimers()
  try {
    mock.spaceSubscription.findUnique.mockReturnValue(new Promise(() => {}))
    const p = billingCustomerEmail('ck1')
    jest.advanceTimersByTime(2_000)
    await expect(p).resolves.toBeUndefined()
  } finally {
    jest.useRealTimers()
  }
})
