/**
 * 캠페인·광고그룹·소재 메타데이터 동기화 (조회 전용).
 * 사라진 항목은 지우지 않는다 — 과거 성과 행의 이름이 필요하다.
 */
import { maskSecrets } from '@/lib/agent/audit'
import { naverRequest, type NaverCred } from '@/lib/agent/integrations/naver-searchad'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { callTimeoutMs, kstToday } from './plan'

export const ENTITY_SYNC_MIN_MS = 15_000
const CALL_MIN_MS = 10_000
const CALL_GAP_MS = 300

export type EntityRow = {
  type: 'CAMPAIGN' | 'ADGROUP' | 'AD'
  entityId: string
  parentId: string | null
  name: string
  campaignType: string | null
  status: string | null
  bidAmt: number | null
  channelKey: string | null
  brandKey: string | null
  productRef: string | null
}

type Raw = Record<string, unknown>

const str = (v: unknown): string | null =>
  (typeof v === 'string' && v) || typeof v === 'number' ? String(v) : null
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)
const obj = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {})

/** 문자열 안의 스토어 URL 에서 마지막 경로 조각을 소문자로. URL 이 없으면 null */
export function brandKeyFromChannel(channelKey: string | null | undefined): string | null {
  const url = channelKey?.match(/(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+\/[^\s)]+/)?.[0]
  if (!url) return null
  return url.replace(/\/+$/, '').split('/').pop()!.toLowerCase()
}

/** 네이버 응답 1건 → 행. id 가 없으면 null(건너뜀) */
export function mapEntity(type: EntityRow['type'], raw: Raw): EntityRow | null {
  const idKey = { CAMPAIGN: 'nccCampaignId', ADGROUP: 'nccAdgroupId', AD: 'nccAdId' }[type]
  const entityId = str(raw[idKey])
  if (!entityId) return null

  const bidAmt = num(type === 'AD' ? obj(raw.adAttr).bidAmt : raw.bidAmt)
  const channelKey = type === 'ADGROUP' ? str(raw.pcChannelKey) : null
  const name = type === 'AD' ? obj(raw.referenceData).productName : raw.name
  return {
    type,
    entityId,
    parentId:
      type === 'ADGROUP' ? str(raw.nccCampaignId) : type === 'AD' ? str(raw.nccAdgroupId) : null,
    name: str(name) ?? entityId,
    campaignType: type === 'CAMPAIGN' ? str(raw.campaignTp) : null,
    status: str(raw.status),
    bidAmt: bidAmt === null ? null : Math.round(bidAmt), // Int 칸
    channelKey,
    brandKey: brandKeyFromChannel(channelKey),
    productRef: type === 'AD' ? str(raw.referenceKey) : null,
  }
}

export type EntitySyncResult = {
  skipped: boolean // 오늘 이미 전부 성공해서 부르지 않음
  complete: boolean // 캠페인·광고그룹·소재까지 전부 성공(skipped 면 true)
  campaigns: number
  adgroups: number
  ads: number
  sampleAdKeys: string[]
  error?: string // 중간 실패 사유(마스킹, 500자)
}

/** 계정 1개의 캠페인(전 유형) + SHOPPING 캠페인의 광고그룹·소재를 upsert. throw 하지 않는다 */
export async function syncNaverAdEntities(
  spaceId: string,
  cred: NaverCred,
  customerId: string,
  opts: { now: Date; deadlineMs: number }
): Promise<EntitySyncResult> {
  const { now, deadlineMs } = opts
  const result: EntitySyncResult = {
    skipped: false,
    complete: false,
    campaigns: 0,
    adgroups: 0,
    ads: 0,
    sampleAdKeys: [],
  }
  const where = { spaceId_customerId: { spaceId, customerId } }
  let called = false

  const fetchList = async (path: string, query?: Record<string, string>): Promise<Raw[]> => {
    if (called) await new Promise((r) => setTimeout(r, CALL_GAP_MS))
    if (deadlineMs - Date.now() < CALL_MIN_MS) throw new Error('시간 부족')
    called = true
    const res = await naverRequest(cred.secret, customerId, 'GET', path, {
      query,
      timeoutMs: callTimeoutMs(deadlineMs),
    })
    // 빈 본문·비-JSON 을 0건으로 보고 완료 처리하지 않는다.
    if (!Array.isArray(res)) throw new Error(`${path} 응답 형식 오류`)
    return res.map(obj)
  }

  const save = async (type: EntityRow['type'], raw: Raw): Promise<EntityRow | null> => {
    const row = mapEntity(type, raw)
    if (!row) return null
    // 건수가 많으면 저장만으로도 마감을 넘긴다.
    if (deadlineMs - Date.now() < CALL_MIN_MS) throw new Error('시간 부족')
    const data = { ...row, customerId, raw: raw as Prisma.InputJsonValue, syncedAt: now }
    await prisma.naverAdEntity.upsert({
      where: { spaceId_entityId: { spaceId, entityId: row.entityId } },
      create: { spaceId, ...data },
      update: data,
    })
    return row
  }

  try {
    const state = await prisma.naverAdAccountState.findUnique({ where })
    if (state?.entitySyncedAt && kstToday(state.entitySyncedAt) >= kstToday(now))
      return { ...result, skipped: true, complete: true }
    if (deadlineMs - Date.now() < ENTITY_SYNC_MIN_MS) throw new Error('시간 부족')

    // 캠페인을 먼저 전부 저장한다 — 하위 조회가 중간에 실패해도 캠페인 이름은 남는다.
    const shopping: string[] = []
    for (const rawCampaign of await fetchList('/ncc/campaigns')) {
      const campaign = await save('CAMPAIGN', rawCampaign)
      if (!campaign) continue
      result.campaigns++
      if (campaign.campaignType === 'SHOPPING') shopping.push(campaign.entityId)
    }

    for (const nccCampaignId of shopping) {
      for (const rawGroup of await fetchList('/ncc/adgroups', { nccCampaignId })) {
        const group = await save('ADGROUP', rawGroup)
        if (!group) continue
        result.adgroups++

        for (const rawAd of await fetchList('/ncc/ads', { nccAdgroupId: group.entityId })) {
          // 소재 필드는 미확정 — 키 이름만 남겨 확인한다(값 없음).
          if (!result.sampleAdKeys.length)
            result.sampleAdKeys = [
              ...Object.keys(rawAd),
              ...Object.keys(obj(rawAd.referenceData)).map((k) => `referenceData.${k}`),
            ]
          if (await save('AD', rawAd)) result.ads++
        }
      }
    }

    await prisma.naverAdAccountState.upsert({
      where,
      create: { spaceId, customerId, entitySyncedAt: now },
      update: { entitySyncedAt: now },
    })
    result.complete = true
  } catch (err) {
    result.error = maskSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500)
  }
  return result
}
