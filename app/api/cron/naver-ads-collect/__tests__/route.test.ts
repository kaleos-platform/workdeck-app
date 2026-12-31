/** @jest-environment node */
import { NextRequest } from 'next/server'
import { GET } from '../route'
import { runNaverAdsCollect } from '@/lib/naver-ads/collect'

jest.mock('@/lib/cron/with-cron-run', () => ({
  withCronRun: (_path: string, handler: (r: unknown) => Promise<Record<string, unknown>>) =>
    handler,
}))
jest.mock('@/lib/naver-ads/collect', () => ({ runNaverAdsCollect: jest.fn() }))

const runMock = runNaverAdsCollect as unknown as jest.Mock

it('마감시각을 시작 + 200초로 넘겨 수집을 돌리고 결과를 돌려준다', async () => {
  runMock.mockResolvedValue({
    targets: 1,
    processed: 3,
    ok: 2,
    none: 1,
    failed: 0,
    building: 0,
    remaining: 0,
  })
  const before = Date.now()
  const detail = await (GET as unknown as (r: NextRequest) => Promise<Record<string, unknown>>)(
    new NextRequest('http://x/api/cron/naver-ads-collect')
  )
  expect(detail).toMatchObject({ processed: 3, failed: 0 })
  const { deadlineMs } = runMock.mock.calls[0][0]
  expect(deadlineMs - before).toBeGreaterThanOrEqual(200_000)
  expect(deadlineMs - before).toBeLessThan(205_000)
})
