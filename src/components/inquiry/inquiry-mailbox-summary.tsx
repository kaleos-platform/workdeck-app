'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { SETTINGS_INTEGRATIONS_PATH } from '@/lib/deck-routes'
import { mailboxLabel, type Mailbox } from './inquiry-mailbox-card'

/** 응대 설정 공통 탭 — Gmail 연결 상태 요약. 연결·해제·Client 입력은 외부 서비스 연결 화면에서 한다 */
export function InquiryMailboxSummary() {
  const [mailboxes, setMailboxes] = useState<Mailbox[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    fetch('/api/d/inquiry/mailboxes')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error())))
      .then((body: { mailboxes: Mailbox[] }) => setMailboxes(body.mailboxes))
      .catch(() => setFailed(true))
  }, [])

  return (
    <section className="space-y-3 text-sm" aria-label="발송 메일함">
      <h3 className="text-lg font-semibold">발송 메일함</h3>
      {failed && <p className="text-muted-foreground">메일함을 불러오지 못했습니다.</p>}
      {mailboxes && mailboxes.length === 0 && (
        <p className="text-muted-foreground">Gmail을 연결하면 답장을 내 주소로 보낼 수 있습니다.</p>
      )}
      {mailboxes && mailboxes.length > 0 && (
        <ul className="divide-y rounded-md border">
          {mailboxes.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <span className="font-medium break-all">{mailboxLabel(m)}</span>
              <span className="text-xs text-muted-foreground">
                {m.status === 'REAUTH_REQUIRED' ? '다시 연결 필요' : '연결됨'}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Button asChild size="sm" variant="outline">
        <Link href={`${SETTINGS_INTEGRATIONS_PATH}?open=gmail`}>Gmail 연결 관리</Link>
      </Button>
    </section>
  )
}
