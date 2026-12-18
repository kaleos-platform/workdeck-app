import 'server-only'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { formatDateToYmdKst, parseYmdDateKst } from '@/lib/date-range'
import { decryptInquiryContact } from '@/lib/inquiry/pii'
import { getInquirySettings } from '@/lib/inquiry/categories'
import { countKnowledgeGaps } from '@/lib/inquiry/knowledge-gaps'
import { INQUIRY_OPEN_STATUSES } from '@/lib/validations/inquiry'

const DAY = 24 * 60 * 60 * 1000
type OpenStatus = (typeof INQUIRY_OPEN_STATUSES)[number]

export type InquiryOverview = {
  hasAny: boolean
  counts: {
    needsReply: number
    draftReady: number
    onHold: number
    spam: number
    open: number
    over24h: number
    today: number
  }
  oldest: {
    id: string
    status: OpenStatus
    summary: string | null
    name: string | null
    createdAt: string
  }[]
  last30: {
    received: number
    replied: number
    medianFirstReplyMs: number | null
    daily: { date: string; received: number }[]
  }
  topCategories: { key: string; label: string; count: number }[]
  knowledgeGaps: number | null
}

const kstTodayStart = (now: Date) => parseYmdDateKst(formatDateToYmdKst(now))!

/** 일별 막대 시작점: KST 오늘 0시 - 29일 */
export function last30Since(now: Date): Date {
  return new Date(kstTodayStart(now).getTime() - 29 * DAY)
}

/** 30칸(마지막=KST 오늘)으로 빈 날을 0 으로 채운다 */
export function fillDaily(rows: { day: string; n: number }[], now: Date) {
  const byDay = new Map(rows.map((r) => [r.day, r.n]))
  const start = last30Since(now).getTime()
  return Array.from({ length: 30 }, (_, i) => {
    const date = formatDateToYmdKst(new Date(start + i * DAY))
    return { date, received: byDay.get(date) ?? 0 }
  })
}

export async function getInquiryOverview(
  spaceId: string,
  brandId: string | null,
  now: Date,
  opts: { includeKnowledgeGaps: boolean }
): Promise<InquiryOverview> {
  const scope = { spaceId, ...(brandId ? { brandId } : {}) }
  const notSpam = { not: 'SPAM_SUSPECTED' as const }
  const open = { in: [...INQUIRY_OPEN_STATUSES] }
  // 건수(접수·답장·중앙값·분류)는 롤링 30일, 일별 막대만 KST 달력 30칸
  const since = new Date(now.getTime() - 30 * DAY)
  const barsSince = last30Since(now)
  const brandSql = brandId ? Prisma.sql`AND "brandId" = ${brandId}` : Prisma.empty

  const [
    hasAny,
    statusGroups,
    over24h,
    today,
    received,
    dailyRows,
    replyRows,
    categoryGroups,
    oldestRows,
    settings,
    knowledgeGaps,
  ] = await Promise.all([
    prisma.inquiryConversation.findFirst({ where: { spaceId }, select: { id: true } }),
    prisma.inquiryConversation.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
    prisma.inquiryConversation.count({
      where: { ...scope, status: open, createdAt: { lte: new Date(now.getTime() - DAY) } },
    }),
    prisma.inquiryConversation.count({
      where: { ...scope, status: notSpam, createdAt: { gte: kstTodayStart(now) } },
    }),
    prisma.inquiryConversation.count({
      where: { ...scope, status: notSpam, createdAt: { gte: since } },
    }),
    // createdAt 은 tz 없는 UTC 값 — 'UTC' 를 먼저 붙여야 KST 날짜가 맞다
    prisma.$queryRaw<{ day: string; n: number }[]>(Prisma.sql`
      SELECT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS day,
             count(*)::int AS n
      FROM "InquiryConversation"
      WHERE "spaceId" = ${spaceId} AND status <> 'SPAM_SUSPECTED' AND "createdAt" >= ${barsSince} ${brandSql}
      GROUP BY 1`),
    // repliedAt 은 마지막 답장 시각이라 첫 답장의 근사값
    prisma.$queryRaw<{ n: number; ms: number | null }[]>(Prisma.sql`
      SELECT count(*)::int AS n,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("repliedAt" - "createdAt"))) * 1000 AS ms
      FROM "InquiryConversation"
      WHERE "spaceId" = ${spaceId} AND "repliedAt" >= ${since} ${brandSql}`),
    prisma.inquiryConversation.groupBy({
      by: ['category'],
      where: { ...scope, status: notSpam, createdAt: { gte: since }, category: { not: null } },
      _count: { _all: true },
      orderBy: { _count: { category: 'desc' } },
      take: 5,
    }),
    prisma.inquiryConversation.findMany({
      where: { ...scope, status: open },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 5,
      select: {
        id: true,
        status: true,
        summary: true,
        createdAt: true,
        // 요약이 없으면(AI 실패·미분류) 문의함처럼 첫 문의 본문 앞부분을 보인다
        messages: {
          where: { direction: 'INBOUND' },
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { bodyText: true },
        },
        contactNameEnc: true,
        contactNameIv: true,
      },
    }),
    getInquirySettings(spaceId),
    opts.includeKnowledgeGaps
      ? countKnowledgeGaps(spaceId, { since, ...(brandId ? { brandId } : {}) })
      : Promise.resolve(null),
  ])

  const n = (s: string) => statusGroups.find((g) => g.status === s)?._count._all ?? 0
  const reply = replyRows[0]
  const labelOf = new Map(settings.categories.map((c) => [c.key, c.label]))

  return {
    hasAny: !!hasAny,
    counts: {
      needsReply: n('NEEDS_REPLY'),
      draftReady: n('DRAFT_READY'),
      onHold: n('ON_HOLD'),
      spam: n('SPAM_SUSPECTED'),
      open: n('NEEDS_REPLY') + n('DRAFT_READY') + n('ON_HOLD'),
      over24h,
      today,
    },
    oldest: oldestRows.map((r) => ({
      id: r.id,
      status: r.status as OpenStatus,
      summary: r.summary ?? r.messages[0]?.bodyText.slice(0, 80) ?? null,
      name: decryptInquiryContact({
        contactNameEnc: r.contactNameEnc,
        contactNameIv: r.contactNameIv,
        contactEmailEnc: null,
        contactEmailIv: null,
        contactPhoneEnc: null,
        contactPhoneIv: null,
      }).name,
      createdAt: r.createdAt.toISOString(),
    })),
    last30: {
      received,
      replied: reply?.n ?? 0,
      medianFirstReplyMs: reply && reply.n > 0 && reply.ms != null ? Math.round(reply.ms) : null,
      daily: fillDaily(dailyRows, now),
    },
    topCategories: categoryGroups.map((g) => ({
      key: g.category!,
      label: labelOf.get(g.category!) ?? g.category!,
      count: g._count._all,
    })),
    knowledgeGaps,
  }
}
