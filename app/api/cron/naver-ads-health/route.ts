import { loadSpaceCredentialConfig } from '@/lib/agent/integrations/space-credential'
import { PROVIDER, type NaverConfig } from '@/lib/agent/integrations/naver-searchad'
import { withCronRun } from '@/lib/cron/with-cron-run'
import { NAVER_ADS_DECK_ID } from '@/lib/deck-routes'
import {
  addDays,
  evaluateHealth,
  kstToday,
  ymdToDate,
  type HealthAlert,
} from '@/lib/naver-ads/plan'
import { prisma } from '@/lib/prisma'
import { sendSystemNotification } from '@/lib/slack/send-notification'

export const runtime = 'nodejs'
export const maxDuration = 60

const BACKFILL_STUCK_MS = 2 * 24 * 3600_000

type Alert = { spaceId: string } & (
  | HealthAlert
  | { customerId: string; kind: 'BACKFILL_STUCK' }
  | { kind: 'NO_CREDENTIAL' }
)

function reason(a: Alert): string {
  switch (a.kind) {
    case 'MISSING':
      return `${a.reportType}: 어제 치를 받지 못했습니다`
    case 'FAILED_2D':
      return `${a.reportType}: 이틀 연속 실패`
    case 'EXPIRING':
      return `${a.reportType}: ${a.count}건이 7일 안에 네이버 보관 기간을 넘깁니다`
    case 'BACKFILL_STUCK':
      return '지난 데이터 등록이 이틀째 끝나지 않았습니다'
    case 'NO_CREDENTIAL':
      return '네이버 검색광고 자격증명을 읽지 못했습니다'
  }
}

/**
 * GET /api/cron/naver-ads-health — 하루 한 번 수집 누락·연속 실패·보관 임박을 운영 채널에 알린다.
 * 해결될 때까지 매일 한 번씩 다시 알린다. 비밀값은 복호화하지 않고 계정 목록(config)만 읽는다.
 */
export const GET = withCronRun('/api/cron/naver-ads-health', async () => {
  const now = new Date()
  const instances = await prisma.deckInstance.findMany({
    where: { deckAppId: NAVER_ADS_DECK_ID, isActive: true },
    select: { spaceId: true, space: { select: { name: true } } },
    orderBy: { spaceId: 'asc' },
  })
  const alerts: Alert[] = []
  const lines: string[] = []

  for (const { spaceId, space } of instances) {
    const found: Alert[] = []
    let customerIds: string[] = []
    try {
      const config = await loadSpaceCredentialConfig<NaverConfig>(spaceId, PROVIDER)
      customerIds = [...new Set(Object.values(config.customers))].filter(Boolean)
    } catch {
      // 아래에서 계정 없음으로 알린다.
    }
    if (!customerIds.length) found.push({ spaceId, kind: 'NO_CREDENTIAL' })

    if (customerIds.length) {
      const logs = await prisma.naverAdCollectionLog.findMany({
        where: {
          spaceId,
          OR: [
            // 어제(D)와 그제(D-1)
            { date: { gte: ymdToDate(addDays(kstToday(now), -2)) } },
            {
              status: { in: ['PENDING', 'FAILED'] },
              // 가장 긴 보관 기간보다 오래된 일지는 판정에 쓰이지 않는다.
              date: { gte: ymdToDate(addDays(kstToday(now), -365)) },
            },
          ],
        },
        select: { customerId: true, date: true, reportType: true, status: true, fetchedAt: true },
      })
      const dated = logs.map((l) => ({ ...l, date: l.date.toISOString().slice(0, 10) }))
      found.push(...evaluateHealth(now, customerIds, dated).map((a) => ({ spaceId, ...a })))

      // 일지 시각은 매일 수집이 갱신하므로 백필 지연은 첫 시도 시각으로 본다.
      const states = await prisma.naverAdAccountState.findMany({
        where: { spaceId, customerId: { in: customerIds } },
        select: { customerId: true, backfillDoneAt: true, backfillStartedAt: true },
      })
      for (const s of states) {
        if (
          !s.backfillDoneAt &&
          s.backfillStartedAt &&
          s.backfillStartedAt.getTime() < now.getTime() - BACKFILL_STUCK_MS
        )
          found.push({ spaceId, customerId: s.customerId, kind: 'BACKFILL_STUCK' })
      }
    }

    alerts.push(...found)
    lines.push(
      ...found.map((a) =>
        [space.name, 'customerId' in a ? a.customerId : null, reason(a)].filter(Boolean).join(' · ')
      )
    )
  }

  let notified = false
  if (alerts.length) {
    const text = [
      ':warning: 네이버 광고 수집 점검',
      ...lines,
      '검색어 전환은 45일 뒤 사라집니다',
    ].join('\n')
    // Slack section 본문 한도(3000자)를 넘으면 발송이 통째로 실패한다.
    const body = text.length > 3000 ? `${text.slice(0, 2999)}…` : text
    notified = await sendSystemNotification({
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: body } }],
      text,
    })
  }
  return { spaces: instances.length, alerts, notified }
})
