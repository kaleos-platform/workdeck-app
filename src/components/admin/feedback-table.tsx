'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABEL,
  FEEDBACK_TYPES,
  FEEDBACK_TYPE_LABEL,
} from '@/lib/feedback/policy'
import type { UserFeedbackStatus, UserFeedbackType } from '@/generated/prisma/enums'

export type FeedbackSubmitter = { kind: 'user' | 'agent'; label: string; email?: string }

export type FeedbackRow = {
  id: string
  createdAt: string
  type: UserFeedbackType
  status: UserFeedbackStatus
  body: string
  submitter: FeedbackSubmitter
  spaceName: string | null
  attachmentCount: number
  replied: boolean
}

export type FeedbackSummary = {
  counts: Record<UserFeedbackStatus, number>
  totalBytes: number
  capBytes: number
}

const ALL = 'ALL'
const mb = (bytes: number) => (bytes / 1048576).toFixed(1)

function href(type: string, status: string, source: string, page: number) {
  const q = new URLSearchParams()
  if (type) q.set('type', type)
  if (status) q.set('status', status)
  if (source) q.set('source', source)
  if (page > 1) q.set('page', String(page))
  const s = q.toString()
  return s ? `/admin/feedback?${s}` : '/admin/feedback'
}

function RepliedBadge() {
  return (
    <span className="ml-1 inline-block rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400">
      답변함
    </span>
  )
}

export function AgentBadge() {
  return (
    <span className="mr-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
      에이전트
    </span>
  )
}

export function FeedbackTable({
  rows,
  summary,
  type,
  status,
  source = '',
  page,
  pageCount,
}: {
  rows: FeedbackRow[]
  summary: FeedbackSummary
  type: string
  status: string
  source?: string
  page: number
  pageCount: number
}) {
  const router = useRouter()
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
        {FEEDBACK_STATUSES.map((s) => `${FEEDBACK_STATUS_LABEL[s]} ${summary.counts[s]}`).join(
          ' · '
        )}
        {' · '}첨부 용량 {mb(summary.totalBytes)}MB / {Math.round(summary.capBytes / 1048576)}MB
      </div>
      <div className="flex flex-wrap gap-2">
        <Select
          value={type || ALL}
          onValueChange={(v) => router.push(href(v === ALL ? '' : v, status, source, 1))}
        >
          <SelectTrigger className="w-36" aria-label="유형 필터">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>전체 유형</SelectItem>
            {FEEDBACK_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {FEEDBACK_TYPE_LABEL[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={status || ALL}
          onValueChange={(v) => router.push(href(type, v === ALL ? '' : v, source, 1))}
        >
          <SelectTrigger className="w-36" aria-label="상태 필터">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>전체 상태</SelectItem>
            {FEEDBACK_STATUSES.map((s) => (
              <SelectItem key={s} value={s}>
                {FEEDBACK_STATUS_LABEL[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={source || ALL}
          onValueChange={(v) => router.push(href(type, status, v === ALL ? '' : v, 1))}
        >
          <SelectTrigger className="w-36" aria-label="출처 필터">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>전체 출처</SelectItem>
            <SelectItem value="user">사용자</SelectItem>
            <SelectItem value="agent">에이전트</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <Link
              href={`/admin/feedback/${r.id}`}
              className="block rounded-lg border p-3 text-sm hover:bg-muted/40"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{new Date(r.createdAt).toLocaleDateString('ko-KR')}</span>
                <span>
                  {FEEDBACK_TYPE_LABEL[r.type]} · {FEEDBACK_STATUS_LABEL[r.status]}
                  {r.replied ? <RepliedBadge /> : null}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 break-words">{r.body}</p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="truncate">
                  {r.submitter.kind === 'agent' ? <AgentBadge /> : null}
                  {r.submitter.label}
                </span>
                <span className="shrink-0">첨부 {r.attachmentCount}</span>
              </div>
            </Link>
          </li>
        ))}
        {rows.length === 0 ? (
          <li className="p-6 text-center text-sm text-muted-foreground">접수된 의견이 없습니다</li>
        ) : null}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full min-w-[970px] table-fixed text-left">
          <colgroup>
            <col className="w-[110px]" />
            <col className="w-[100px]" />
            <col className="w-[80px]" />
            <col className="w-[72px]" />
            <col className="w-[200px]" />
            <col className="w-[140px]" />
            <col />
            <col className="w-[60px]" />
          </colgroup>
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="p-2">접수일</th>
              <th className="p-2">유형</th>
              <th className="p-2">상태</th>
              <th className="p-2">답변</th>
              <th className="p-2">제출자</th>
              <th className="p-2">작업 공간</th>
              <th className="p-2">본문 요약</th>
              <th className="p-2">첨부</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              // 행 전체 클릭: 링크는 본문 칸 하나만 두고 after 로 행을 덮는다(탭 정지 1개·새 탭 열기 유지)
              <tr
                key={r.id}
                className="relative border-b align-top text-sm hover:bg-muted/40 has-[a:focus-visible]:bg-muted/40 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-ring"
              >
                <td className="p-2 text-xs text-muted-foreground">
                  {new Date(r.createdAt).toLocaleDateString('ko-KR')}
                </td>
                <td className="p-2">{FEEDBACK_TYPE_LABEL[r.type]}</td>
                <td className="p-2 whitespace-nowrap">{FEEDBACK_STATUS_LABEL[r.status]}</td>
                <td className="p-2 whitespace-nowrap">
                  {r.replied ? (
                    <span className="text-emerald-700 dark:text-emerald-400">보냄</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="truncate p-2 text-xs" title={r.submitter.label}>
                  {r.submitter.kind === 'agent' ? <AgentBadge /> : null}
                  {r.submitter.label}
                </td>
                <td className="truncate p-2 text-xs" title={r.spaceName ?? ''}>
                  {r.spaceName ?? '—'}
                </td>
                <td className="p-2">
                  <Link
                    href={`/admin/feedback/${r.id}`}
                    className="line-clamp-2 break-words outline-none after:absolute after:inset-0 hover:underline"
                  >
                    {r.body}
                  </Link>
                </td>
                <td className="p-2">{r.attachmentCount}</td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-6 text-center text-sm text-muted-foreground">
                  접수된 의견이 없습니다
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {pageCount > 1 ? (
        <div className="flex items-center justify-center gap-4 text-sm">
          {page > 1 ? <Link href={href(type, status, source, page - 1)}>이전</Link> : null}
          <span className="text-muted-foreground">
            {page} / {pageCount}
          </span>
          {page < pageCount ? <Link href={href(type, status, source, page + 1)}>다음</Link> : null}
        </div>
      ) : null}
    </div>
  )
}
