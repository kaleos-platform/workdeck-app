'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { fetchWithMfa } from '@/lib/auth/mfa-client'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import {
  REPLY_BODY_MAX,
  REPLY_DEFAULT_BODY,
  REPLY_RETRY_WINDOW_MS,
  REPLY_STALE_SENDING_MS,
} from '@/lib/feedback/policy'
import { REPLY_SUBJECT, renderFeedbackReply } from '@/lib/feedback/reply-content'
import type { UserFeedbackReplyStatus, UserFeedbackType } from '@/generated/prisma/enums'

export type FeedbackReplyView = {
  id: string
  body: string
  status: UserFeedbackReplyStatus
  attempt: number
  errorCode: string | null
  senderEmail: string | null
  toEmail: string
  replyTo: string
  markDone: boolean
  createdAt: string
  attemptAt: string
  sentAt: string | null
}

type Props = {
  feedbackId: string
  feedback: { type: UserFeedbackType; body: string; createdAt: string }
  /** 받는 사람이 없으면 이유 문구 */
  recipient: { email: string } | { reason: string }
  replyTo: string
  replies: FeedbackReplyView[]
}

const BADGE = {
  SENT: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400',
  PENDING: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-400',
  FAILED: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-400',
} as const

const fmt = (iso: string) => new Date(iso).toLocaleString('ko-KR')

export function FeedbackReplySection({ feedbackId, feedback, recipient, replyTo, replies }: Props) {
  const router = useRouter()
  // 결과 불명(2분 넘은 발송 중)·재확인 시간(23시간) 판정이 열어 둔 화면에서도 갱신되게 30초마다 다시 계산한다
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const [body, setBody] = useState(REPLY_DEFAULT_BODY)
  const [markDone, setMarkDone] = useState(true)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [clientKey, setClientKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const isPending = (r: FeedbackReplyView) =>
    r.status === 'UNKNOWN' ||
    (r.status === 'SENDING' && now - new Date(r.attemptAt).getTime() > REPLY_STALE_SENDING_MS)
  const locked = replies.some((r) => r.status === 'SENDING' || r.status === 'UNKNOWN')
  const trimmed = body.trim()
  const email = 'email' in recipient ? recipient.email : null

  async function post(url: string, payload: unknown, busyKey: string) {
    setBusy(busyKey)
    try {
      const res = await fetchWithMfa(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.message ?? '처리에 실패했습니다')
      const status = json?.reply?.status as UserFeedbackReplyStatus | undefined
      if (status === 'SENT') toast.success('답변을 보냈습니다')
      else if (status === 'FAILED')
        toast.error('메일을 보내지 못했습니다. 내용을 확인한 뒤 다시 쓰세요')
      else if (status === 'UNKNOWN')
        toast.warning('발송 결과를 확인하지 못했습니다. 아래에서 결과를 확인해 주세요')
      else if (status === 'SENDING')
        toast.warning(
          '발송 중이거나 결과를 아직 확인하지 못했습니다. 2분 뒤 아래에서 확인해 주세요'
        )
      setConfirmOpen(false)
      router.refresh()
      return json?.reply as FeedbackReplyView | undefined
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '처리에 실패했습니다')
      // 결과를 알 수 없는 오류여도 서버 상태를 다시 읽는다
      router.refresh()
    } finally {
      setBusy(null)
    }
  }

  async function submit() {
    if (!email) return
    const reply = await post(
      `/api/admin/feedback/${feedbackId}/replies`,
      { clientKey, body: trimmed, markDone, expectedEmail: email },
      'send'
    )
    if (reply?.status === 'SENT') setBody(REPLY_DEFAULT_BODY)
    // 실패·불명이면 같은 키를 재사용하지 않도록 Dialog 를 닫았을 때 새 키를 만든다
  }

  function resolve(r: FeedbackReplyView, action: 'retry' | 'markSent' | 'markFailed') {
    return post(
      `/api/admin/feedback/${feedbackId}/replies/${r.id}/resolve`,
      { action, attempt: r.attempt },
      `${r.id}:${action}`
    )
  }

  const preview = renderFeedbackReply({
    body: trimmed,
    feedback: { ...feedback, createdAt: new Date(feedback.createdAt) },
  })

  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4">
      <h2 className="text-sm font-medium text-muted-foreground">답변</h2>

      {replies.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {replies.map((r) => {
            const pending = isPending(r)
            const withinRetry = now - new Date(r.createdAt).getTime() <= REPLY_RETRY_WINDOW_MS
            const tone = r.status === 'SENT' ? 'SENT' : r.status === 'FAILED' ? 'FAILED' : 'PENDING'
            const label =
              r.status === 'SENT'
                ? '보냄'
                : r.status === 'FAILED'
                  ? '실패'
                  : pending
                    ? '결과 불명'
                    : '발송 중'
            return (
              <li key={r.id} className="rounded-md border p-3 text-sm">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className={`rounded px-1.5 py-0.5 font-medium ${BADGE[tone]}`}>
                    {label}
                  </span>
                  <span>{fmt(r.sentAt ?? r.createdAt)}</span>
                  <span>· {r.senderEmail ?? '(탈퇴한 운영자)'}</span>
                  <span>· 받는 주소 {r.toEmail}</span>
                  {r.errorCode ? <span>· {r.errorCode}</span> : null}
                </div>
                <p className="break-words whitespace-pre-wrap">{r.body}</p>
                {r.status === 'FAILED' ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => setBody(r.body)}
                  >
                    본문 가져와 다시 쓰기
                  </Button>
                ) : null}
                {pending ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      메일이 나갔는지 확인하지 못했습니다.{' '}
                      {withinRetry
                        ? '같은 요청으로 다시 확인하면 이미 받은 메일은 중복 발송되지 않습니다.'
                        : '재확인 가능 시간(23시간)이 지났습니다. Resend 로그에서 발송 여부를 확인한 뒤 처리하세요.'}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {withinRetry ? (
                        <Button
                          size="sm"
                          disabled={busy !== null}
                          onClick={() => void resolve(r, 'retry')}
                        >
                          {busy === `${r.id}:retry` ? (
                            <Loader2 className="size-4 animate-spin" />
                          ) : null}
                          결과 다시 확인
                        </Button>
                      ) : null}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void resolve(r, 'markSent')}
                      >
                        보낸 것으로 처리
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy !== null}
                        onClick={() => void resolve(r, 'markFailed')}
                      >
                        안 보낸 것으로 처리
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}

      {'reason' in recipient ? (
        <p className="text-sm text-muted-foreground">{recipient.reason}</p>
      ) : locked ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">
          결과를 확인하지 못한 답변이 있어 새 답변을 쓸 수 없습니다. 위에서 먼저 처리해 주세요.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <Textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={8}
            maxLength={REPLY_BODY_MAX}
            aria-label="답변 내용"
          />
          <div className="text-right text-xs text-muted-foreground">
            {body.length.toLocaleString('ko-KR')} / {REPLY_BODY_MAX.toLocaleString('ko-KR')}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={markDone}
              onCheckedChange={(v) => setMarkDone(v === true)}
              className="mt-0.5"
            />
            <span>
              보낸 뒤 완료로 바꾸기
              <span className="block text-xs text-muted-foreground">
                완료로 바뀌면 첨부 이미지가 30일 뒤 자동 삭제됩니다.
              </span>
            </span>
          </label>
          <div>
            <Button
              disabled={trimmed.length === 0}
              onClick={() => {
                setClientKey(crypto.randomUUID())
                setConfirmOpen(true)
              }}
            >
              답변 보내기
            </Button>
          </div>
        </div>
      )}

      <Dialog open={confirmOpen} onOpenChange={(o) => busy === null && setConfirmOpen(o)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>이 주소로 답변을 보낼까요?</DialogTitle>
            <DialogDescription>보낸 메일은 되돌릴 수 없습니다.</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[72px_1fr] gap-y-1 text-sm">
            <dt className="text-muted-foreground">받는 주소</dt>
            <dd className="font-medium break-all">{email}</dd>
            <dt className="text-muted-foreground">회신 주소</dt>
            <dd className="break-all">{replyTo}</dd>
            <dt className="text-muted-foreground">제목</dt>
            <dd>{REPLY_SUBJECT}</dd>
            <dt className="text-muted-foreground">완료 처리</dt>
            <dd>{markDone ? '보낸 뒤 완료로 바꿈' : '상태 그대로'}</dd>
          </dl>
          <pre className="max-h-64 overflow-y-auto rounded-md border bg-muted/40 p-3 text-xs break-words whitespace-pre-wrap">
            {preview.text}
          </pre>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setConfirmOpen(false)}
              disabled={busy !== null}
            >
              취소
            </Button>
            <Button onClick={() => void submit()} disabled={busy !== null}>
              {busy === 'send' ? <Loader2 className="size-4 animate-spin" /> : null}
              {busy === 'send' ? '보내는 중...' : '보내기'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
