import { applyBatchOutboundForBatch, DELETED_OPTION_MATCH_MESSAGE } from '../batch-outbound'
import { applyBatchOutbound } from '@/lib/inv/movement-processor'

jest.mock('@/lib/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/inv/movement-processor', () => ({
  ...jest.requireActual('@/lib/inv/movement-processor'),
  applyBatchOutbound: jest.fn(),
}))

const order = { channelId: 'c', shippingMethod: { locationId: 'l' } }
const txWith = (lines: unknown[]) => ({
  invMovement: { count: jest.fn().mockResolvedValue(0) },
  delOrderItem: { findMany: jest.fn().mockResolvedValue(lines) },
})

beforeEach(() => jest.clearAllMocks())

it('fulfillment 에 삭제 옵션이 있으면 묶음 전체를 막고 아무것도 차감하지 않는다', async () => {
  const tx = txWith([
    { optionId: 'ok', option: { deletedAt: null }, quantity: 3, fulfillments: [], order },
    {
      optionId: null,
      option: null,
      quantity: 1,
      fulfillments: [
        { optionId: 'ok', quantity: 2, option: { deletedAt: null } },
        { optionId: 'gone', quantity: 1, option: { deletedAt: new Date() } },
      ],
      order,
    },
  ])
  await expect(applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))).rejects.toThrow(
    DELETED_OPTION_MATCH_MESSAGE
  )
  expect(applyBatchOutbound).not.toHaveBeenCalled()
})

it('직접 매칭 optionId 가 삭제 옵션이면 400 MovementError', async () => {
  const tx = txWith([
    { optionId: 'gone', option: { deletedAt: new Date() }, quantity: 4, fulfillments: [], order },
  ])
  await expect(
    applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))
  ).rejects.toMatchObject({ status: 400, message: DELETED_OPTION_MATCH_MESSAGE })
  expect(applyBatchOutbound).not.toHaveBeenCalled()
})

it('활성 옵션·미매칭만 있으면 기존처럼 차감(미매칭은 제외)', async () => {
  const tx = txWith([
    { optionId: 'ok', option: { deletedAt: null }, quantity: 3, fulfillments: [], order },
    { optionId: null, option: null, quantity: 9, fulfillments: [], order },
  ])
  await applyBatchOutboundForBatch(tx as never, 's', 'b', new Date(0))
  expect(applyBatchOutbound).toHaveBeenCalledWith(
    tx,
    's',
    [{ optionId: 'ok', locationId: 'l', channelId: 'c', quantity: 3 }],
    new Date(0),
    'b'
  )
})
