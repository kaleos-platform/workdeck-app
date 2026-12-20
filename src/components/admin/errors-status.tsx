import Link from 'next/link'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { ErrorStatus } from '@/lib/sentry/status-data'
import { cn } from '@/lib/utils'

const REPO_PR = 'https://github.com/kaleos-platform/workdeck-app/pull/'
const TAB_CLS = 'inline-flex min-h-11 items-center border-b-2 px-3 text-sm sm:min-h-9'

// 페이지 단위 탭(서버 렌더 링크). 현재 탭은 aria-current
export function ErrorsPageTabs({ active }: { active: 'list' | 'status' }) {
  const tab = (key: 'list' | 'status', href: string, label: string) => (
    <Link
      href={href}
      aria-current={active === key ? 'page' : undefined}
      className={cn(
        TAB_CLS,
        active === key
          ? 'border-primary font-medium text-foreground'
          : 'border-transparent text-muted-foreground hover:text-foreground'
      )}
    >
      {label}
    </Link>
  )
  return (
    <nav aria-label="오류 화면" className="flex gap-1 border-b">
      {tab('list', '/admin/errors', '오류 목록')}
      {tab('status', '/admin/errors?tab=status', '처리 현황')}
    </nav>
  )
}

const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const when = (iso: string) =>
  Number.isNaN(Date.parse(iso))
    ? '—'
    : new Date(iso).toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
function dur(ms?: number) {
  if (ms === undefined) return '—'
  const m = Math.round(ms / 60_000)
  if (m < 60) return `${m}분`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h}시간 ${m % 60}분` : `${Math.floor(h / 24)}일 ${h % 24}시간`
}
const OUTCOME = {
  resolved: '해결',
  faded: '자연 소멸',
  ongoing: '진행 중',
  unknown: '확인 불가',
} as const

function Pill({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <Badge variant="secondary" className="gap-1.5 px-2.5 py-1 text-sm font-normal">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </Badge>
  )
}

export function ErrorsStatus({ status }: { status: ErrorStatus | null }) {
  if (!status) {
    return <p className="text-sm text-destructive">처리 현황을 불러오지 못했습니다</p>
  }
  const { counts, urgent, done } = status
  const prs = counts.prs
  const star = counts.resolvedIn30d.complete ? '' : '+'
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
        <p>
          Sentry 무료 요금제는 30일만 보관해 그 전 기록은 없습니다 · 집계 {hhmm(status.generatedAt)}
          (5분마다 갱신)
        </p>
        {status.partial && (
          <p className="text-foreground">{`일부만 집계(${status.missed}건 확인 못 함)`}</p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <Pill label="최근 30일 처음 발생" value={counts.firstSeen30d} />
        <Pill label="현재 해결됨" value={counts.resolvedNow} />
        <Pill label="30일 안 해결 처리됨" value={`${counts.resolvedIn30d.n}${star}`} />
        <Pill label="현재 제외됨" value={counts.ignoredNow} />
        <Pill
          label="자동 수정 PR"
          value={`열림 ${prs.open} · 머지 ${prs.merged} · 닫힘 ${prs.closed} · 미검증 ${prs.unverified}`}
        />
      </div>

      <section className="flex flex-col gap-2" aria-label="긴급 오류">
        <h2 className="text-sm font-semibold">긴급 오류</h2>
        <p className="text-sm text-muted-foreground tabular-nums">
          회차 {urgent.episodes} · 해결 {urgent.resolved} · 자연 소멸 {urgent.faded} · 진행 중{' '}
          {urgent.ongoing}
          {urgent.unknown > 0 && ` · 확인 불가 ${urgent.unknown}`}
          {urgent.medianMs !== undefined && ` · 해결 중앙값 ${dur(urgent.medianMs)}`}
        </p>
        {urgent.rows.length > 0 && (
          <ul className="flex flex-col divide-y rounded-md border text-sm">
            {urgent.rows.map((r) => (
              <li
                key={`${r.issue.id}-${r.since}`}
                className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              >
                <a
                  href={r.issue.permalink}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary hover:underline"
                >
                  {r.issue.shortId}
                </a>
                <span className="text-muted-foreground tabular-nums">{when(r.since)} 감지</span>
                <Badge variant={r.outcome === 'ongoing' ? 'destructive' : 'secondary'}>
                  {OUTCOME[r.outcome]}
                </Badge>
                <span className="text-muted-foreground tabular-nums">{dur(r.ms)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-label="처리 완료">
        <h2 className="text-sm font-semibold">처리 완료</h2>
        {done.length === 0 ? (
          <div className="flex flex-col items-start gap-2 rounded-md border p-4 text-sm">
            <p className="text-muted-foreground">
              최근 30일에 처리 완료된 오류가 없습니다. 위 지표는 그대로 집계됩니다.
            </p>
            <Link
              href="/admin/errors"
              className="inline-flex min-h-11 items-center text-primary hover:underline sm:min-h-0"
            >
              오류 목록 보기
            </Link>
          </div>
        ) : (
          <Table className="min-w-[760px] table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead className="sticky left-0 z-10 w-[140px] bg-background sm:w-[260px]">
                  오류
                </TableHead>
                <TableHead className="w-[180px]">결과</TableHead>
                <TableHead className="w-[120px]">걸린 시간</TableHead>
                <TableHead className="w-[140px]">마지막 처리</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {done.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="sticky left-0 z-10 bg-background align-top">
                    <a
                      href={d.permalink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-11 items-center text-primary hover:underline sm:min-h-0"
                    >
                      {d.shortId}
                    </a>{' '}
                    <span className="text-xs text-muted-foreground">
                      {d.service === 'web' ? '웹' : '워커'}
                    </span>
                    <div className="truncate text-sm" title={d.title}>
                      {d.title}
                    </div>
                  </TableCell>
                  <TableCell className="align-top">
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant="secondary">
                        {d.relapsed
                          ? '재발'
                          : d.status === 'resolved'
                            ? '해결됨'
                            : d.status === 'ignored'
                              ? '제외됨'
                              : '미해결'}
                      </Badge>
                      {d.prs.map((p) => (
                        <a
                          key={p.pr}
                          href={`${REPO_PR}${p.pr}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-11 items-center sm:min-h-0"
                        >
                          <Badge variant="outline">
                            PR #{p.pr}{' '}
                            {p.state === 'open' ? '열림' : p.state === 'merged' ? '머지' : '닫힘'} ↗
                          </Badge>
                        </a>
                      ))}
                      {d.prUnverified && <Badge variant="outline">미검증</Badge>}
                      {d.analysisOnly && <Badge variant="outline">분석만</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="align-top tabular-nums">{dur(d.durationMs)}</TableCell>
                  <TableCell className="align-top tabular-nums">{when(d.lastAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
        <li>Sentry 30일 보관 한도 안의 기록만 집계합니다.</li>
        <li>30일보다 전에 시작된 긴급 에피소드는 표시하지 않습니다.</li>
        <li>
          Sentry 는 재발 표시를 약 7일 뒤 지우므로, 그보다 오래된 재발 이슈는 「재발」·「30일 안
          해결 처리됨」에서 빠질 수 있습니다.
        </li>
        <li>
          30일 넘게 발생이 없던 오류가 오늘 해결된 경우는 조회 대상에 없어 빠질 수 있고, 상세 조회는
          호출 예산 안에서만 하므로 일부 칸은 「—」일 수 있습니다.
        </li>
        <li>
          「자연 소멸」은 사람이 해결 처리하지 않았는데 러너가 24시간 조용함을 확인하고 긴급을 푼
          경우입니다. 해결로 세지 않습니다.
        </li>
        <li>「미검증」은 서명 없는 수기 PR 메모로, 사실로 세지 않고 링크도 만들지 않습니다.</li>
      </ul>
    </div>
  )
}
