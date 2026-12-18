import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { INQUIRY_HOME_PATH, getInquiryConversationPath } from '@/lib/deck-routes'
import type { InquiryOverview } from '@/lib/inquiry/overview'
import { formatInquiryWait, InquiryStatusBadge } from './inquiry-status'

const HOUR = 3600e3

export function InquiryWaitList({ rows, now }: { rows: InquiryOverview['oldest']; now: number }) {
  return (
    <ul className="divide-y rounded-md border">
      {rows.map((r) => {
        const wait = Math.max(0, now - new Date(r.createdAt).getTime())
        const late = wait > 24 * HOUR
        const width = Math.max(2, Math.min(wait / (72 * HOUR), 1) * 100)
        return (
          <li key={r.id}>
            <Link
              href={getInquiryConversationPath(r.id, INQUIRY_HOME_PATH)}
              className="block min-h-11 space-y-1.5 px-3 py-2.5 hover:bg-muted/50"
            >
              <div className="flex items-center gap-2">
                <InquiryStatusBadge status={r.status} />
                <span className="truncate text-sm font-medium">{r.summary ?? '(요약 없음)'}</span>
              </div>
              {r.name && <div className="truncate text-xs text-muted-foreground">{r.name}</div>}
              <div className="flex items-center gap-3">
                <div className="h-2 flex-1 rounded-full bg-muted" aria-hidden>
                  <div
                    className={`h-2 rounded-full ${late ? 'bg-amber-500 dark:bg-amber-400' : 'bg-primary'}`}
                    style={{ width: `${width}%` }}
                  />
                </div>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {formatInquiryWait(wait)}
                </span>
                {late && (
                  <span className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="size-3.5" aria-hidden />
                    24시간 넘음
                  </span>
                )}
              </div>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
