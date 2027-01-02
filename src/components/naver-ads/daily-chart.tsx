'use client'

import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useBelowSm } from '@/hooks/use-below-sm'
import { count, mdLabel, pct, won } from '@/lib/naver-ads/format'
import type { DailyPoint } from '@/lib/naver-ads/overview-core'

type ChartDatum = {
  date: string
  cost: number | null
  roas: number | null
  unknown: boolean
  note: string | null
}

function noteFor({ state, before, partial }: DailyPoint): string | null {
  if (state === 'ZERO') return '광고비·구매 0(노출 수 미확인)'
  if (state === 'OFF') return '노출 없음'
  if (state !== 'UNKNOWN') return null
  if (before) return partial ? '일부 계정 보관 시작 전' : '보관 시작 전'
  return partial ? '일부 계정 수집 안 됨' : '수집되지 않은 날'
}

export function toChartData(daily: DailyPoint[]): ChartDatum[] {
  return daily.map((d) => ({
    date: d.date,
    cost: d.cost,
    roas: d.purchaseRoas,
    unknown: d.state === 'UNKNOWN',
    note: noteFor(d),
  }))
}

/** 이웃한 수집 안 된 날을 빗금 하나로 묶는다 */
export function hatchRanges(data: ChartDatum[]): { x1: string; x2: string }[] {
  const ranges: { x1: string; x2: string }[] = []
  data.forEach((d, i) => {
    if (!d.unknown) return
    if (data[i - 1]?.unknown) ranges[ranges.length - 1].x2 = d.date
    else ranges.push({ x1: d.date, x2: d.date })
  })
  return ranges
}

export function chartSummary(daily: DailyPoint[]): string {
  const known = daily.some((d) => d.state !== 'UNKNOWN')
  const total = daily.reduce((sum, d) => (d.cost === null ? sum : sum + d.cost), 0)
  const unknown = daily.filter((d) => d.state === 'UNKNOWN' && !d.before).length
  const off = daily.filter((d) => d.state === 'OFF').length
  const before = daily.filter((d) => d.before).length
  return [
    `${mdLabel(daily[0].date)}~${mdLabel(daily[daily.length - 1].date)} 광고비 합계 ${won(known ? total : null)}`,
    `수집 안 된 날 ${unknown}일`,
    `노출 없는 날 ${off}일`,
    ...(before ? [`보관 시작 전 ${before}일`] : []),
  ].join(', ')
}

const tick = { fontSize: 11, fill: 'var(--muted-foreground)' }

function ChartTooltip({
  active,
  payload,
}: {
  active?: boolean
  payload?: { payload: ChartDatum }[]
}) {
  const d = payload?.[0]?.payload
  if (!active || !d) return null
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground tabular-nums">
      <p className="font-medium">{mdLabel(d.date)}</p>
      {d.note ? (
        <p>{d.note}</p>
      ) : (
        <>
          <p>{`광고비 ${won(d.cost)}`}</p>
          <p>{`구매 ROAS ${pct(d.roas)}`}</p>
        </>
      )}
    </div>
  )
}

export function DailyChart({ daily }: { daily: DailyPoint[] }) {
  const mobile = useBelowSm()
  const shown = mobile ? daily.slice(-14) : daily
  const data = toChartData(shown)
  const hasBefore = shown.some((d) => d.before)
  const hasPartial = shown.some((d) => d.partial)

  return (
    <section className="space-y-1">
      <h2 className="text-lg font-semibold">일별 추이</h2>
      <p className="text-xs text-muted-foreground">광고비(막대) · 구매 ROAS(선)</p>
      <div role="img" aria-label={chartSummary(daily)}>
        <ResponsiveContainer width="100%" height={220}>
          <ComposedChart data={data} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
            <defs>
              <pattern
                id="naver-ads-hatch"
                width={6}
                height={6}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line x1={0} y1={0} x2={0} y2={6} stroke="var(--muted-foreground)" />
              </pattern>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis
              dataKey="date"
              tickFormatter={(v: string) => v.slice(5).replace('-', '/')}
              tickLine={false}
              axisLine={{ stroke: 'var(--border)' }}
              tick={tick}
              minTickGap={16}
            />
            <YAxis
              width={56}
              tickFormatter={(v: number) => count(v)}
              tickLine={false}
              axisLine={false}
              tick={tick}
            />
            <YAxis
              yAxisId="roas"
              orientation="right"
              width={44}
              tickFormatter={(v: number) => pct(v)}
              tickLine={false}
              axisLine={false}
              tick={tick}
            />
            {hatchRanges(data).map(({ x1, x2 }) => (
              <ReferenceArea
                key={x1}
                x1={x1}
                x2={x2}
                fill="url(#naver-ads-hatch)"
                fillOpacity={0.5}
              />
            ))}
            {/* filterNull 을 끄지 않으면 값이 없는 날에는 설명이 안 뜬다 */}
            <Tooltip
              content={<ChartTooltip />}
              cursor={{ fill: 'var(--muted)' }}
              filterNull={false}
              isAnimationActive={false}
            />
            <Bar
              dataKey="cost"
              fill="var(--chart-2)"
              maxBarSize={20}
              // 값이 있는 날은 최소 2px. 값이 없는 날(null)은 빈칸
              minPointSize={(value) => (value == null ? 0 : 2)}
              isAnimationActive={false}
            />
            <Line
              yAxisId="roas"
              dataKey="roas"
              stroke="var(--chart-1)"
              strokeWidth={2}
              dot={shown.length > 90 ? false : { r: 2 }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="text-xs text-muted-foreground">▨ 수집 안 됨 · 빈칸 노출 없음 · 낮은 막대 0원</p>
      {mobile && daily.length > 14 && (
        <p className="text-xs text-muted-foreground">마지막 14일만 표시</p>
      )}
      {hasBefore && <p className="text-xs text-muted-foreground">▨ 에는 보관 시작 전 날도 포함</p>}
      {hasPartial && (
        <p className="text-xs text-muted-foreground">
          일부 계정만 빠진 날은 그래프에서 빼고, 위 합계에는 수집된 계정을 넣습니다
        </p>
      )}
    </section>
  )
}
