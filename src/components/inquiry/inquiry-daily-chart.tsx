'use client'

import { useBelowSm } from '@/hooks/use-below-sm'
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis } from 'recharts'

type Day = { date: string; received: number }

const md = (date: string) => {
  const [, m, d] = date.split('-')
  return { m: Number(m), d: Number(d) }
}

export function dailyChartSummary(days: Day[]): string {
  const total = days.reduce((s, x) => s + x.received, 0)
  if (total === 0) return `최근 ${days.length}일 접수 0건`
  const top = days.reduce((a, b) => (b.received > a.received ? b : a))
  const { m, d } = md(top.date)
  return `최근 ${days.length}일 접수 ${total}건, 가장 많은 날 ${m}월 ${d}일 ${top.received}건`
}

function Bars({ days, interval }: { days: Day[]; interval: number }) {
  return (
    <ResponsiveContainer width="100%" height={96}>
      <BarChart data={days} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
        <XAxis
          dataKey="date"
          interval={interval}
          tickFormatter={(v: string) => `${md(v).m}/${md(v).d}`}
          tickLine={false}
          axisLine={false}
          tick={{ fontSize: 11 }}
        />
        <Tooltip
          cursor={{ fill: 'var(--muted)' }}
          contentStyle={{
            background: 'var(--popover)',
            color: 'var(--popover-foreground)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            fontSize: 12,
          }}
          labelStyle={{ color: 'var(--popover-foreground)' }}
          itemStyle={{ color: 'var(--popover-foreground)' }}
          isAnimationActive={false}
          labelFormatter={(v) => `${md(String(v)).m}월 ${md(String(v)).d}일`}
          formatter={(v) => [`${v}건`, '접수']}
        />
        <Bar
          dataKey="received"
          fill="var(--primary)"
          radius={[2, 2, 0, 0]}
          isAnimationActive={false}
        />
      </BarChart>
    </ResponsiveContainer>
  )
}

export function InquiryDailyChart({ days }: { days: Day[] }) {
  const mobile = useBelowSm()
  const shown = mobile ? days.slice(-14) : days
  return (
    <div role="img" aria-label={dailyChartSummary(shown)}>
      <Bars days={shown} interval={6} />
    </div>
  )
}
