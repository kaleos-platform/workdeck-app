import { brandKeyFromChannel, mapEntity, syncNaverAdEntities } from '../entities'
import { prisma } from '@/lib/prisma'
import { naverRequest } from '@/lib/agent/integrations/naver-searchad'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    naverAdAccountState: { findUnique: jest.fn(), upsert: jest.fn() },
    naverAdEntity: { upsert: jest.fn() },
  },
}))
jest.mock('@/lib/agent/integrations/naver-searchad', () => ({ naverRequest: jest.fn() }))

const naverRequestMock = naverRequest as jest.Mock
const stateFindMock = prisma.naverAdAccountState.findUnique as jest.Mock
const stateUpsertMock = prisma.naverAdAccountState.upsert as jest.Mock
const entityUpsertMock = prisma.naverAdEntity.upsert as jest.Mock

const NOW = new Date('2027-01-01T03:00:00Z') // KST 2027-01-01 12:00
const CRED = {
  id: 'c1',
  secret: { apiKey: 'k', secretKey: 's' },
  config: { managerCustomerId: '1', customers: {} },
}
const RESPONSES: Record<string, unknown> = {
  '/ncc/campaigns': [
    { nccCampaignId: 'cmp-1', name: '쇼핑', campaignTp: 'SHOPPING', status: 'PAUSED' },
    { nccCampaignId: 'cmp-2', name: '파워링크', campaignTp: 'WEB_SITE', status: 'PAUSED' },
  ],
  '/ncc/adgroups': [{ nccAdgroupId: 'grp-1', nccCampaignId: 'cmp-1', name: '그룹' }],
  '/ncc/ads': [{ nccAdId: 'nad-1', nccAdgroupId: 'grp-1', referenceData: { productName: '상품' } }],
}
const respond = async (_s: unknown, _c: unknown, _m: unknown, path: string) => RESPONSES[path]

let opts: { now: Date; deadlineMs: number }
const run = () => syncNaverAdEntities('sp1', CRED, '4409937', opts)

beforeEach(() => {
  jest.resetAllMocks()
  naverRequestMock.mockImplementation(respond)
  stateFindMock.mockResolvedValue(null)
  opts = { now: NOW, deadlineMs: Date.now() + 200_000 }
})

it('채널 표시 문자열에서 브랜드 키를 뽑는다', () => {
  expect(brandKeyFromChannel('에이엠엘 aml (https://smartstore.naver.com/ameaning)')).toBe(
    'ameaning'
  )
  expect(brandKeyFromChannel('크림드 kreamd (https://smartstore.naver.com/kreamd)')).toBe('kreamd')
  expect(brandKeyFromChannel('smartstore.naver.com/ameaning')).toBe('ameaning')
  expect(brandKeyFromChannel('https://smartstore.naver.com/Kreamd/')).toBe('kreamd')
  expect(brandKeyFromChannel('주소 없는 채널')).toBeNull()
  expect(brandKeyFromChannel(null)).toBeNull()
})

it('광고그룹: 채널 원문·브랜드·입찰가·상위 캠페인을 담는다', () => {
  const key = '에이엠엘 aml (https://smartstore.naver.com/ameaning)'
  expect(
    mapEntity('ADGROUP', {
      nccAdgroupId: 'grp-1',
      nccCampaignId: 'cmp-1',
      name: '그룹',
      status: 'PAUSED',
      bidAmt: 50,
      pcChannelKey: key,
      pcChannelId: 'bsn-1',
    })
  ).toEqual({
    type: 'ADGROUP',
    entityId: 'grp-1',
    parentId: 'cmp-1',
    name: '그룹',
    campaignType: null,
    status: 'PAUSED',
    bidAmt: 50,
    channelKey: key,
    brandKey: 'ameaning',
    productRef: null,
  })
  expect(mapEntity('ADGROUP', { name: 'id 없음' })).toBeNull()
})

it('소재: 상품명·입찰가·상품번호를 담고 상품명이 없으면 id 를 이름으로 쓴다', () => {
  expect(
    mapEntity('AD', {
      nccAdId: 'nad-1',
      nccAdgroupId: 'grp-1',
      referenceData: { productName: '상품' },
      adAttr: { bidAmt: 70 },
      referenceKey: '123',
    })
  ).toMatchObject({ parentId: 'grp-1', name: '상품', bidAmt: 70, productRef: '123' })
  expect(mapEntity('AD', { nccAdId: 'nad-2' })).toMatchObject({
    name: 'nad-2',
    bidAmt: null,
    productRef: null,
  })
})

it('SHOPPING 캠페인만 광고그룹·소재를 따라가고, 전부 성공하면 완료 시각을 적는다', async () => {
  const r = await run()
  expect(r).toMatchObject({
    skipped: false,
    complete: true,
    campaigns: 2,
    adgroups: 1,
    ads: 1,
    sampleAdKeys: ['nccAdId', 'nccAdgroupId', 'referenceData', 'referenceData.productName'],
  })
  expect(naverRequestMock.mock.calls.map((c) => c[3])).toEqual([
    '/ncc/campaigns',
    '/ncc/adgroups',
    '/ncc/ads',
  ])
  expect(naverRequestMock.mock.calls.map((c) => c[4].query)).toEqual([
    undefined,
    { nccCampaignId: 'cmp-1' },
    { nccAdgroupId: 'grp-1' },
  ])
  expect(naverRequestMock.mock.calls.every((c) => c[4].timeoutMs <= 20_000)).toBe(true)
  expect(entityUpsertMock).toHaveBeenCalledTimes(4)
  expect(entityUpsertMock.mock.calls[0][0].where).toEqual({
    spaceId_entityId: { spaceId: 'sp1', entityId: 'cmp-1' },
  })
  expect(stateUpsertMock.mock.calls[0][0].update).toEqual({ entitySyncedAt: NOW })
})

it('소재 조회가 실패하면 완료로 적지 않는다', async () => {
  naverRequestMock.mockImplementation(async (s, c, m, path: string) => {
    if (path === '/ncc/ads') throw new Error('boom')
    return respond(s, c, m, path)
  })
  const r = await run()
  expect(r).toMatchObject({ complete: false, campaigns: 2, adgroups: 1, ads: 0 })
  expect(r.error).toBe('boom')
  expect(stateUpsertMock).not.toHaveBeenCalled()
})

it('캠페인 조회가 실패해도 throw 하지 않고 미완료로 돌려준다', async () => {
  naverRequestMock.mockRejectedValue(new Error('boom'))
  expect(await run()).toMatchObject({ complete: false, campaigns: 0 })
})

it('배열이 아닌 응답은 완료로 적지 않는다', async () => {
  naverRequestMock.mockResolvedValue(null)
  expect(await run()).toMatchObject({ complete: false, campaigns: 0 })
  expect(stateUpsertMock).not.toHaveBeenCalled()
})

it('오늘 이미 전부 동기화했으면 네이버를 부르지 않는다', async () => {
  stateFindMock.mockResolvedValue({ entitySyncedAt: new Date('2026-12-31T15:30:00Z') }) // KST 2027-01-01 00:30
  expect(await run()).toMatchObject({ skipped: true, complete: true })
  expect(naverRequestMock).not.toHaveBeenCalled()
})

it('저장 중에 마감이 가까워지면 멈추고 완료로 적지 않는다', async () => {
  let now = Date.now()
  const spy = jest.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    naverRequestMock.mockImplementation(async (s, c, m, path: string) => {
      if (path === '/ncc/ads') now = opts.deadlineMs - 5_000
      return respond(s, c, m, path)
    })
    expect(await run()).toMatchObject({ complete: false, ads: 0, error: '시간 부족' })
    expect(entityUpsertMock).toHaveBeenCalledTimes(3)
    expect(stateUpsertMock).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
  }
})

it('소수 입찰가는 정수로 반올림한다', () => {
  expect(mapEntity('ADGROUP', { nccAdgroupId: 'grp-1', bidAmt: 50.5 })?.bidAmt).toBe(51)
  expect(mapEntity('AD', { nccAdId: 'nad-1', adAttr: { bidAmt: 70.4 } })?.bidAmt).toBe(70)
})

it('남은 시간이 15초 미만이면 부르지 않는다', async () => {
  opts.deadlineMs = Date.now() + 14_000
  expect(await run()).toMatchObject({ skipped: false, complete: false, error: '시간 부족' })
  expect(naverRequestMock).not.toHaveBeenCalled()
})
