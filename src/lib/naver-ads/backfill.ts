/**
 * 첫 수집 때의 백필 대상 등록 (조회 전용).
 * /stats 일별로 활동일을 찾아 수집 일지에 PENDING 으로 넣는다. 보고서는 여기서 받지 않는다.
 */
import { naverRequest, type NaverCred } from '@/lib/agent/integrations/naver-searchad'
import { prisma } from '@/lib/prisma'
import {
  activityDays,
  addDays,
  backfillItems,
  callTimeoutMs,
  kstToday,
  parseStatsDaily,
  ymdToDate,
  type DailyStat,
} from './plan'

/** 남은 시간이 이보다 적으면 다음 캠페인을 시작하지 않는다 */
export const BACKFILL_CAMPAIGN_MIN_MS = 20_000
const BACKFILL_DAYS = 365
const CHUNK_DAYS = 92
const CALL_GAP_MS = 300

/**
 * 계정 1개의 백필 대상 등록. 기간 = [kstToday - 365일, 어제]. 캠페인 하나가 끝날 때마다 진행을 저장한다.
 * 시간이 모자라면 finished: false. 네이버·DB 오류는 throw — 그때까지 끝낸 캠페인은 저장돼 있다.
 */
export async function enqueueNaverAdsBackfill(input: {
  spaceId: string
  cred: NaverCred
  customerId: string
  now: Date
  deadlineMs: number
}): Promise<{ campaigns: number; done: number; finished: boolean; enqueued: number }> {
  const { spaceId, cred, customerId, now, deadlineMs } = input
  const where = { spaceId_customerId: { spaceId, customerId } }
  const state = await prisma.naverAdAccountState.upsert({
    where,
    create: { spaceId, customerId },
    update: {},
  })
  await prisma.naverAdAccountState.updateMany({
    where: { spaceId, customerId, backfillStartedAt: null },
    data: { backfillStartedAt: now },
  })

  const list = await naverRequest(cred.secret, customerId, 'GET', '/ncc/campaigns', {
    timeoutMs: callTimeoutMs(deadlineMs),
  })
  // 형식이 틀린 응답을 「캠페인 0개」로 보고 완료 처리하지 않는다.
  if (!Array.isArray(list)) throw new Error('/ncc/campaigns 응답 형식 오류')
  const ids = list.map((c): string => {
    const id = (c as { nccCampaignId?: unknown } | null)?.nccCampaignId
    if (typeof id !== 'string' || !id) throw new Error('/ncc/campaigns 응답 형식 오류')
    return id
  })

  const today = kstToday(now)
  const from = addDays(today, -BACKFILL_DAYS)
  const to = addDays(today, -1)
  const done = new Set(state.backfillCampaignsDone)
  let enqueued = 0

  for (const campaignId of ids) {
    if (done.has(campaignId)) continue
    if (deadlineMs - Date.now() < BACKFILL_CAMPAIGN_MIN_MS) break

    const stats: DailyStat[] = []
    for (let since = from; since <= to; since = addDays(since, CHUNK_DAYS)) {
      const last = addDays(since, CHUNK_DAYS - 1)
      await new Promise((r) => setTimeout(r, CALL_GAP_MS))
      const res = await naverRequest(cred.secret, customerId, 'GET', '/stats', {
        query: {
          id: campaignId, // 일별은 단일 id 만 받는다
          fields: JSON.stringify(['salesAmt', 'ccnt']),
          timeRange: JSON.stringify({ since, until: last < to ? last : to }),
          timeIncrement: '1',
        },
        timeoutMs: callTimeoutMs(deadlineMs),
      })
      stats.push(...parseStatsDaily(res))
    }

    const data = backfillItems(now, customerId, activityDays(stats), from, to).map((item) => ({
      ...item,
      spaceId,
      date: ymdToDate(item.date),
      status: 'PENDING' as const,
    }))
    enqueued += await prisma.$transaction(async (tx) => {
      const { count } = await tx.naverAdCollectionLog.createMany({ data, skipDuplicates: true })
      await tx.naverAdAccountState.update({
        where,
        data: { backfillCampaignsDone: { push: campaignId } },
      })
      return count
    })
    done.add(campaignId)
  }

  const doneCount = ids.filter((id) => done.has(id)).length
  const finished = doneCount === ids.length
  if (finished) await prisma.naverAdAccountState.update({ where, data: { backfillDoneAt: now } })
  return { campaigns: ids.length, done: doneCount, finished, enqueued }
}
