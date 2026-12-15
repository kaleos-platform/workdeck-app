import { withCronRun } from '@/lib/cron/with-cron-run'
import {
  listCafe24Channels,
  runCafe24Observe,
  runCafe24Refresh,
} from '@/lib/channel-orders/adapters/cafe24'

export const runtime = 'nodejs'

/** 미종결 재조회 시한 — maxDuration 300초 안에서 응답·마감 여유를 남긴다. */
const REFRESH_BUDGET_MS = 240_000
const KST = 9 * 3_600_000

/**
 * GET /api/cron/channel-orders-cafe24 — 30분마다 카페24 주문을 읽기 전용으로 관측한다(채널 직렬).
 * KST 08:30 회차만, 모든 채널 관측이 끝난 뒤 미종결 재조회를 한다(하루 1번, 09시 대사 전).
 */
export const GET = withCronRun('/api/cron/channel-orders-cafe24', async () => {
  const startedAt = Date.now()
  const kst = new Date(startedAt + KST)
  const channels = await listCafe24Channels()
  const results = []
  for (const { channelId } of channels) {
    results.push(await runCafe24Observe(channelId))
  }
  const refresh = []
  if (kst.getUTCHours() === 8 && kst.getUTCMinutes() >= 30) {
    for (const { channelId } of channels) {
      refresh.push(await runCafe24Refresh(channelId, startedAt + REFRESH_BUDGET_MS))
    }
  }
  return { channels: results.length, results, ...(refresh.length ? { refresh } : {}) }
})
