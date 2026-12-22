'use client'

import { type ReactNode, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  INQUIRY_FORM_NEW_PATH,
  INQUIRY_INBOX_PATH,
  INQUIRY_KNOWLEDGE_PATH,
} from '@/lib/deck-routes'
import type { InquiryOverview } from '@/lib/inquiry/overview'
import { InquiryDailyChart } from './inquiry-daily-chart'
import { InquiryWaitList } from './inquiry-wait-list'

const ALL = '__all__'
const pulse = 'animate-pulse motion-reduce:animate-none rounded-md bg-muted'

function medianLabel(ms: number | null): string {
  if (ms == null) return '—'
  const h = Math.round(ms / 3600e3)
  return h < 1 ? `${Math.max(1, Math.round(ms / 60e3))}분` : `${h}시간`
}

export function InquiryHome({ canAdmin }: { canAdmin: boolean }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const brandId = params.get('brandId')
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([])
  const [loaded, setLoaded] = useState<{ brandId: string | null; data: InquiryOverview } | null>(
    null
  )
  const data = loaded && loaded.brandId === brandId ? loaded.data : null
  const [failed, setFailed] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    fetch('/api/d/inquiry/brands')
      .then((r) => (r.ok ? r.json() : { brands: [] }))
      .then((d: { brands: { id: string; name: string }[] }) => setBrands(d.brands))
      .catch(() => setBrands([]))
  }, [])

  const load = useCallback(
    (signal?: AbortSignal) => {
      const qs = brandId ? `?brandId=${encodeURIComponent(brandId)}` : ''
      fetch(`/api/d/inquiry/overview${qs}`, { signal })
        .then((r) => {
          if (!r.ok) throw new Error('overview')
          return r.json() as Promise<InquiryOverview>
        })
        .then((d) => {
          if (signal?.aborted) return
          setNow(Date.now())
          setFailed(false)
          setLoaded({ brandId, data: d })
        })
        .catch(() => {
          if (!signal?.aborted) setFailed(true)
        })
    },
    [brandId]
  )

  useEffect(() => {
    const ac = new AbortController()
    load(ac.signal)
    return () => ac.abort()
  }, [load])

  const inbox = (status: string, extra = '') => {
    const q = new URLSearchParams({ status })
    if (brandId) q.set('brandId', brandId)
    return `${INQUIRY_INBOX_PATH}?${q.toString()}${extra}`
  }

  const brandSelect = brands.length >= 2 && (
    <Select
      value={brandId ?? ALL}
      onValueChange={(v) => {
        const next = new URLSearchParams(params.toString())
        if (v === ALL) next.delete('brandId')
        else next.set('brandId', v)
        const qs = next.toString()
        router.replace(qs ? `${pathname}?${qs}` : pathname)
      }}
    >
      <SelectTrigger className="w-full sm:w-44" aria-label="브랜드">
        <SelectValue placeholder="브랜드" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>모든 브랜드</SelectItem>
        {brands.map((b) => (
          <SelectItem key={b.id} value={b.id}>
            {b.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )

  if (failed)
    return (
      <div className="space-y-3">
        {brandSelect}
        <p className="text-sm text-destructive">현황을 불러오지 못했어요.</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setFailed(false)
            load()
          }}
        >
          다시 불러오기
        </Button>
      </div>
    )

  if (!data)
    return (
      <div className="space-y-6" aria-busy>
        {brandSelect}
        <div className={`${pulse} h-16`} />
        <div className={`${pulse} h-40`} />
        <div className={`${pulse} h-28`} />
        <div className={`${pulse} h-24`} />
      </div>
    )

  if (!data.hasAny)
    return (
      <div className="space-y-3 py-16 text-center">
        <h2 className="text-lg font-semibold">아직 접수된 문의가 없어요</h2>
        <p className="text-sm text-muted-foreground">
          문의가 들어오면 여기에서 처리할 일과 응대 현황을 볼 수 있어요.
        </p>
        {canAdmin && (
          <Button asChild>
            <Link href={INQUIRY_FORM_NEW_PATH}>문의 폼 만들기</Link>
          </Button>
        )}
      </div>
    )

  const c = data.counts
  const chips: [string, number, string, boolean?][] = [
    ['답장 필요', c.needsReply, 'NEEDS_REPLY', true],
    ['초안 준비', c.draftReady, 'DRAFT_READY'],
    ['보류', c.onHold, 'ON_HOLD'],
    ['24시간 넘게 대기', c.over24h, 'OPEN', true],
    ['오늘 접수', c.today, 'ALL'],
    ['스팸 의심', c.spam, 'SPAM_SUSPECTED'],
  ]
  const l = data.last30
  const maxCategory = Math.max(1, ...data.topCategories.map((t) => t.count))

  return (
    <div className="space-y-4">
      {brandSelect}

      <section className="space-y-3 rounded-lg border bg-card p-4">
        <h2 className="text-lg font-semibold tabular-nums">처리할 문의 {c.open}건</h2>
        <div className="flex flex-wrap gap-2">
          {chips.map(([label, n, status, urgent]) => (
            <Button
              key={label}
              variant="outline"
              size="sm"
              asChild
              className={`min-h-11 sm:min-h-8 ${
                n === 0
                  ? 'text-muted-foreground'
                  : urgent
                    ? 'border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 hover:text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400 dark:hover:bg-amber-900'
                    : ''
              }`}
            >
              <Link href={inbox(status)}>
                {label} <span className={`tabular-nums ${n > 0 ? 'font-semibold' : ''}`}>{n}</span>
              </Link>
            </Button>
          ))}
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="오래 기다리는 문의"
          action={
            <Link
              href={inbox('OPEN')}
              className="inline-flex min-h-11 items-center text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline sm:min-h-8"
            >
              문의함에서 모두 보기
            </Link>
          }
        >
          {data.oldest.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">지금 처리할 문의가 없어요</p>
          ) : (
            <InquiryWaitList rows={data.oldest} now={now} />
          )}
        </Panel>

        <Panel title="많이 들어온 분류">
          {data.topCategories.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">분류된 문의가 아직 없어요</p>
          ) : (
            <ul className="divide-y">
              {data.topCategories.map((t) => (
                <li key={t.key}>
                  <Link
                    href={inbox('ALL', `&category=${encodeURIComponent(t.key)}`)}
                    className="grid min-h-11 grid-cols-[minmax(0,7rem)_1fr_3rem] items-center gap-3 px-4 text-sm hover:bg-muted/50"
                  >
                    <span className="truncate">{t.label}</span>
                    {/* 분류끼리 비교하는 가로 막대 — 가장 많은 분류가 칸을 다 채운다 */}
                    <span className="h-2.5 rounded-full bg-muted" aria-hidden>
                      <span
                        className="block h-full rounded-full bg-chart-2"
                        style={{ width: `${Math.max(4, (t.count / maxCategory) * 100)}%` }}
                      />
                    </span>
                    <span className="text-right font-medium tabular-nums">{t.count}건</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {data.knowledgeGaps !== null && (
            <p className="border-t px-4 py-3 text-sm text-muted-foreground">
              응대 지식이 부족한 질문 <span className="tabular-nums">{data.knowledgeGaps}</span>건
              {canAdmin && (
                <>
                  {' '}
                  <Link href={INQUIRY_KNOWLEDGE_PATH} className="underline underline-offset-4">
                    응대 지식 보기
                  </Link>
                </>
              )}
            </p>
          )}
        </Panel>
      </div>

      <Panel title="최근 30일">
        <dl className="flex flex-wrap gap-x-10 gap-y-3 px-4 pt-4">
          {(
            [
              ['접수', `${l.received}건`],
              ['답장', `${l.replied}건`],
              ['첫 답장까지 중앙값', medianLabel(l.medianFirstReplyMs)],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="space-y-1">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="text-xl font-semibold tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        <div className="px-2 pt-2 pb-3">
          <InquiryDailyChart days={l.daily} />
        </div>
      </Panel>
    </div>
  )
}

// 현황 화면의 구역 하나. 카드 중첩 없이 머리줄 + 본문(목록은 가장자리까지)
function Panel({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="overflow-hidden rounded-lg border bg-card">
      <div className="flex min-h-12 items-center justify-between gap-2 border-b px-4">
        <h3 className="text-sm font-medium">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}
