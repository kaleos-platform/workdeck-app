'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ChevronDown, Loader2, PauseCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { INQUIRY_SETTINGS_PATH, SETTINGS_COMPANY_PATH } from '@/lib/deck-routes'
import type { ReplyMailContext } from '@/lib/inquiry/reply-mail'
import { SLACK_ALREADY_APPROVED } from '@/lib/inquiry/slack-approved'
import { mailboxLabel } from './inquiry-mailbox-card'
import { ReplyMailPreview } from './reply-mail-preview'
import { SPAM_REASON_LABELS, formatInquiryDateTime, type InquiryStatus } from './inquiry-status'

export type DraftInfo = {
  id: string
  bodyText: string
  missingInfo: string[]
  priorRefsCount: number
  action: { status: string; error: string | null } | null
}

export type DraftConversation = {
  id: string
  status: InquiryStatus
  category: string | null
  summary: string | null
  spamReason: string | null
  resolvedNote: string | null
  triageState: 'PENDING' | 'DONE' | 'FAILED'
  sendState: 'IDLE' | 'SENDING' | 'SENT' | 'UNKNOWN'
  /** 결과 불명 복구용 — 서버가 준 값을 그대로 되돌려 보낸다 */
  sendAttemptAt: string | null
  sendLockActionId: string | null
  senderMailbox: {
    emailAddress: string
    sendAsAddress?: string | null
    status: 'ACTIVE' | 'REAUTH_REQUIRED'
  } | null
  /** 웹 발송이 지금 설정으로 실제 쓰는 메일함 — 발송 확인창·발신 줄에 쓴다 */
  replyMailbox: {
    emailAddress: string
    sendAsAddress?: string | null
    status: 'ACTIVE' | 'REAUTH_REQUIRED'
  } | null
  /** 결과 불명(UNKNOWN) 대화에서 잠긴 action 의 워크덱 기본 발송 기록 — Gmail 이면 null */
  workdeckDelivery?: { status: string } | null
  /** 워크덱 기본 발송을 쓰는 경우 — 회신 주소가 없거나 기능이 꺼져 있으면 발송을 막는다 */
  workdeckSender: { fromAddress: string | null; replyTo: string | null; available: boolean } | null
  brand: { id: string; name: string } | null
  messages: {
    id: string
    direction: string
    bodyText: string
    aiMeta?: { sentMail?: { via?: string } } | null
    /** 워크덱 기본 발송의 전달 상태(웹훅 반영) — Gmail 발송이면 없다 */
    delivery?: { status: string }
  }[]
  latestDraft: DraftInfo | null
  requiresWebReview: boolean
  activeCategories: { key: string; label: string }[]
  replyTemplate: { templateMd: string; signatureMd: string }
  /** 지금 설정으로 발송될 메일 머리·하단 — 미리보기에 쓴다 */
  mailPreview: ReplyMailContext
  recipientMasked: string
  /** 보류 사유·시각 — 보류 중이 아니면 null */
  holdReason: string | null
  heldAt: string | null
  /** 원문 파기 시각 — 있으면 답장할 수 없다 */
  rawPurgedAt: string | null
  /** 원문 보관 만료 예정일 — 파기됐으면 null */
  rawRetentionUntil: string | null
}

// 서버 SEND_RELEASE_WAIT_MS 와 같은 30분 — 서버가 최종 판정하고 화면은 버튼 비활성·안내만 한다
const RELEASE_WAIT_MS = 30 * 60 * 1000
const DELIVERY_HINT = '반송·전달 여부는 그 Gmail 메일함에서 확인하세요'

// 워크덱 기본 발송 전달 상태 문구 — warn 이면 경고색
const WORKDECK_DELIVERY_LABELS: Record<string, { text: string; warn?: boolean }> = {
  SENT: { text: '발송됨(전달 확인 전)' },
  DELIVERED: { text: '전달됨' },
  BOUNCED: { text: '반송됨 — 주소를 확인해 다시 연락해 주세요', warn: true },
  COMPLAINED: { text: '수신자가 스팸으로 신고했습니다', warn: true },
  FAILED: { text: '전달 여부 확인 필요', warn: true },
  FAILED_UNKNOWN: { text: '전달 여부 확인 필요', warn: true },
}

type Notice = { tone: 'error' | 'info'; title: string; text: string }

/** 워크덱 기본 발송으로 보낸 답장의 전달 상태 줄 */
function WorkdeckDeliveryLine({ status }: { status?: string }) {
  const label = status ? WORKDECK_DELIVERY_LABELS[status] : undefined
  return (
    <p className="text-xs text-muted-foreground">
      워크덱 기본 발송으로 보냈습니다
      {label && (
        <>
          {' · '}
          <span className={label.warn ? 'text-amber-700 dark:text-amber-400' : undefined}>
            {label.text}
          </span>
        </>
      )}
    </p>
  )
}

/** 발송 위치 문구 — 메일함이 없으면 응대 설정 링크 */
function SenderLine({ c }: { c: DraftConversation }) {
  const brand = c.brand?.name ?? '공통'
  if (c.workdeckSender) {
    const w = c.workdeckSender
    if (!w.available) return <>{brand} · 워크덱 기본 발송은 준비 중이라 지금은 보낼 수 없습니다</>
    if (!w.replyTo)
      return (
        <>
          {brand} · 회신 주소가 없어 보낼 수 없습니다 —{' '}
          <Link href={SETTINGS_COMPANY_PATH} className="underline underline-offset-2">
            회사·브랜드에서 이메일 입력
          </Link>
        </>
      )
    return (
      <>
        {brand} · 워크덱 기본 발송 · 회신: {w.replyTo} · {c.recipientMasked}에게 발송
      </>
    )
  }
  if (!c.replyMailbox) {
    return (
      <>
        {brand} · 발신 메일함이 정해지지 않았습니다 —{' '}
        <Link href={`${INQUIRY_SETTINGS_PATH}?tab=brand`} className="underline underline-offset-2">
          브랜드별 응대에서 선택
        </Link>
      </>
    )
  }
  return (
    <>
      {brand} · {mailboxLabel(c.replyMailbox)}에서 {c.recipientMasked}에게 발송
    </>
  )
}

/** 결과 불명 — 보낸편지함 확인 안내와 ADMIN 이상 수동 복구(서버가 권한을 판정) */
function UnknownSendAlert({
  c,
  busy,
  onRecover,
}: {
  c: DraftConversation
  busy: string | null
  onRecover: (resolution: 'MARK_SENT' | 'RELEASE') => Promise<void>
}) {
  const [now, setNow] = useState(() => Date.now())
  const [confirm, setConfirm] = useState<'MARK_SENT' | 'RELEASE' | null>(null)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  const waitMs = c.sendAttemptAt ? new Date(c.sendAttemptAt).getTime() + RELEASE_WAIT_MS - now : 0
  const waitMin = Math.max(0, Math.ceil(waitMs / 60000))
  const noAction = c.sendLockActionId === null
  const where = c.senderMailbox ? mailboxLabel(c.senderMailbox) : '발신 메일함'
  // 워크덱 기본 발송은 서버가 발송 결과를 확정한다 — 보낸편지함 확인·수동 복구 대신 상태만 안내한다
  const wd = c.workdeckDelivery?.status
  if (wd) {
    const text =
      wd === 'SENDING'
        ? '자동으로 발송 결과를 확인하는 중입니다. 잠시 뒤 새로고침해 주세요.'
        : wd === 'FAILED_UNKNOWN'
          ? '발송 결과를 확인하지 못해 운영팀 확인이 필요합니다.'
          : '발송은 완료됐고 기록을 맞추는 중입니다. 잠시 뒤 새로고침해 주세요.'
    return (
      <Alert variant="destructive">
        <AlertTriangle aria-hidden />
        <AlertTitle>워크덱 기본 발송 결과</AlertTitle>
        <AlertDescription>{text}</AlertDescription>
      </Alert>
    )
  }

  return (
    <Alert variant="destructive">
      <AlertTriangle aria-hidden />
      <AlertTitle>발송 결과를 확인하지 못했습니다</AlertTitle>
      <AlertDescription>
        <p>발송 결과를 확인하지 못했습니다. {where} 보낸편지함을 확인해 주세요.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null || noAction}
            onClick={() => setConfirm('MARK_SENT')}
          >
            보냈음으로 표시
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null || noAction || waitMin > 0}
            onClick={() => setConfirm('RELEASE')}
          >
            안 갔음, 다시 보낼 수 있게
          </Button>
        </div>
        {waitMin > 0 && (
          <p className="mt-1 text-xs">다시 보낼 수 있게 하려면 {waitMin}분 뒤 가능합니다.</p>
        )}
      </AlertDescription>
      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm === 'MARK_SENT' ? '보낸 것으로 표시할까요?' : '다시 보낼 수 있게 할까요?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'MARK_SENT'
                ? `${where} 보낸편지함에서 답장이 나간 것을 확인했을 때만 표시하세요. 문의가 답장 완료로 바뀝니다.`
                : `${where} 보낸편지함에 답장이 없는 것을 확인했을 때만 누르세요. 이미 나갔다면 고객이 같은 답장을 두 번 받게 됩니다.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>취소</AlertDialogCancel>
            <AlertDialogAction
              className={
                confirm === 'RELEASE' ? buttonVariants({ variant: 'destructive' }) : undefined
              }
              disabled={busy !== null}
              onClick={async (e) => {
                e.preventDefault()
                if (!confirm) return
                await onRecover(confirm)
                setConfirm(null)
              }}
            >
              {busy === 'recover' && <Loader2 className="animate-spin" aria-hidden />}
              확인
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Alert>
  )
}

async function call(path: string, init?: RequestInit) {
  try {
    const res = await fetch(path, init)
    const data = (await res.json().catch(() => null)) as {
      message?: string
      outcome?: 'SENT' | 'FAILED'
    } | null
    return { res, data }
  } catch {
    return {
      res: null,
      data: { message: '네트워크 연결을 확인한 뒤 다시 시도해 주세요.' } as { message: string },
    }
  }
}

/** 문의 상세 — 분류·요약·답장 초안·발송. 서버가 권한과 발송 가능 여부를 최종 판정한다. */
/** AI 초안이 없으면 답장 템플릿 + 빈 줄 + 서명으로 시작한다 */
function initialBody(c: DraftConversation): string {
  if (c.latestDraft) return c.latestDraft.bodyText
  const { templateMd, signatureMd } = c.replyTemplate
  return [templateMd.trim(), signatureMd.trim()].filter(Boolean).join('\n\n')
}

export function InquiryDraftPanel({
  c,
  onChanged,
}: {
  c: DraftConversation
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [resolveOpen, setResolveOpen] = useState(false)
  const [regenOpen, setRegenOpen] = useState(false)
  const [holdOpen, setHoldOpen] = useState(false)
  const [holdNote, setHoldNote] = useState('')
  const [previewOpen, setPreviewOpen] = useState(false)
  const [note, setNote] = useState('')
  const draft = c.latestDraft
  const [body, setBody] = useState(() => initialBody(c))
  // 새 초안이 생기면(다시 만들기·발송 시도 뒤) 편집창을 그 내용으로 맞춘다 — 안내 메시지는 유지
  const [seenDraftId, setSeenDraftId] = useState(draft?.id ?? null)
  if ((draft?.id ?? null) !== seenDraftId) {
    setSeenDraftId(draft?.id ?? null)
    setBody(initialBody(c))
  }

  async function run(
    key: string,
    path: string,
    init: RequestInit | undefined,
    success: string,
    onOk?: () => void
  ) {
    setBusy(key)
    setNotice(null)
    const { res, data } = await call(path, init)
    setBusy(null)
    if (res?.ok) {
      toast.success(success)
      onOk?.()
      onChanged()
      return data
    }
    setNotice({
      tone: 'error',
      title: res?.status === 409 ? '처리할 수 없는 상태입니다' : '처리하지 못했습니다',
      text: data?.message ?? '잠시 후 다시 시도해 주세요.',
    })
    // 이미 상태가 바뀐 경우가 많아 화면을 다시 맞춘다
    if (res?.status === 409) onChanged()
    return null
  }

  const post = (
    key: string,
    action: string,
    payload: unknown,
    success: string,
    onOk?: () => void
  ) =>
    run(
      key,
      `/api/d/inquiry/conversations/${c.id}/${action}`,
      {
        method: 'POST',
        ...(payload === undefined
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
      },
      success,
      onOk
    )

  function changeCategory(category: string) {
    run(
      'category',
      `/api/d/inquiry/conversations/${c.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category }),
      },
      '분류를 바꿨습니다'
    )
  }

  async function recover(resolution: 'MARK_SENT' | 'RELEASE') {
    await post(
      'recover',
      'send-recovery',
      { resolution, actionId: c.sendLockActionId },
      resolution === 'MARK_SENT' ? '보낸 것으로 표시했습니다' : '다시 보낼 수 있게 했습니다'
    )
  }

  function regenerate() {
    return post('regen', 'regenerate', undefined, '초안을 다시 만들었습니다')
  }

  async function send() {
    setBusy('send')
    setNotice(null)
    const { res, data } = await call(`/api/d/inquiry/conversations/${c.id}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    })
    setBusy(null)
    setConfirmOpen(false)
    if (res?.ok && data?.outcome === 'SENT') {
      toast.success(
        c.workdeckSender ? '답장을 보냈습니다(워크덱 기본 발송)' : '답장을 보냈습니다(Gmail 접수)',
        c.workdeckSender ? undefined : { description: DELIVERY_HINT }
      )
    } else if (res?.ok) {
      setNotice({
        tone: 'error',
        title: '답장을 보내지 못했습니다',
        text: data?.message ?? '발송 채널이 아직 연결되지 않았습니다.',
      })
    } else if (res?.status === 409) {
      // 409 는 Slack 승인 외에도 발송 중·상태 변경 등이 있다 — 서버 메시지가 Slack 승인 상수일 때만 그 제목
      const slackApprovedMsg = data?.message === SLACK_ALREADY_APPROVED
      setNotice({
        tone: 'error',
        title: slackApprovedMsg ? 'Slack에서 이미 승인됨' : '처리할 수 없는 상태입니다',
        text: data?.message ?? '잠시 후 다시 시도해 주세요.',
      })
    } else {
      setNotice({
        tone: 'error',
        title: '답장을 보내지 못했습니다',
        text: data?.message ?? '잠시 후 다시 시도해 주세요.',
      })
    }
    onChanged()
  }

  // ── 스팸 의심: 초안 영역 대신 해제 버튼
  if (c.status === 'SPAM_SUSPECTED') {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">스팸 의심</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            스팸으로 보이는 문의라 답장 초안을 만들지 않았습니다. 정상 문의라면 풀어 주세요.
          </p>
          <p>걸린 이유: {SPAM_REASON_LABELS[c.spamReason ?? ''] ?? c.spamReason ?? '이유 없음'}</p>
          {notice && <NoticeAlert notice={notice} />}
          <Button
            variant="outline"
            disabled={busy !== null}
            onClick={() => post('spam', 'spam-release', undefined, '스팸 의심을 풀었습니다')}
          >
            {busy === 'spam' && <Loader2 className="animate-spin" aria-hidden />}
            스팸 아님
          </Button>
        </CardContent>
      </Card>
    )
  }

  // ── 답장 완료·처리 완료: 읽기 전용 + 다시 열기
  if (c.status === 'REPLIED' || c.status === 'RESOLVED_NO_REPLY') {
    const sent = [...c.messages].reverse().find((m) => m.direction === 'OUTBOUND_SENT')
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">
            {c.status === 'REPLIED' ? '보낸 답장' : '답장 없이 완료'}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {c.status === 'REPLIED' ? (
            <div className="rounded-md bg-muted/40 p-3 whitespace-pre-wrap">
              {sent?.bodyText ?? '(보낸 답장 내용이 없습니다)'}
            </div>
          ) : (
            <p>이유: {c.resolvedNote ?? '-'}</p>
          )}
          {c.status === 'REPLIED' &&
            (sent?.aiMeta?.sentMail?.via === 'workdeck' ? (
              <WorkdeckDeliveryLine status={sent.delivery?.status} />
            ) : (
              <p className="text-xs text-muted-foreground">{DELIVERY_HINT}</p>
            ))}
          {notice && <NoticeAlert notice={notice} />}
          <Button
            variant="outline"
            disabled={busy !== null}
            onClick={() => post('reopen', 'reopen', undefined, '다시 열었습니다')}
          >
            {busy === 'reopen' && <Loader2 className="animate-spin" aria-hidden />}
            다시 열기
          </Button>
        </CardContent>
      </Card>
    )
  }

  // ── 답장 필요·초안 준비: 편집
  const expired = draft?.action?.status === 'EXPIRED'
  const slackApproved = draft?.action?.status === 'APPROVED' || draft?.action?.status === 'EXECUTED'
  const unknownSend = c.sendState === 'UNKNOWN'
  const sending = c.sendState === 'SENDING' || unknownSend
  // 만료는 잠그지 않는다 — 고쳐서 발송하면 서버가 새 초안·승인 요청을 만든다
  const locked = slackApproved || sending
  const warnings = draft?.missingInfo ?? []
  const needsWarning = warnings.length > 0 || c.requiresWebReview
  const onHold = c.status === 'ON_HOLD'
  const purged = !!c.rawPurgedAt
  const statusText = onHold
    ? '보류 중 — 직접 쓴 답장만 보낼 수 있습니다'
    : slackApproved
      ? 'Slack 승인됨'
      : unknownSend
        ? '발송 결과 확인 필요'
        : sending
          ? '발송 중'
          : expired
            ? '초안 만료'
            : draft?.action?.status === 'PENDING'
              ? '초안 준비 · Slack 승인 대기'
              : draft
                ? '초안 준비'
                : '초안 없음 · 직접 작성'

  // 발송을 막는 잠금 원인은 항상 본문 위에 둔다. 잠금이 아닌 막는 경고는 가장 높은 하나만 위에,
  // 나머지(와 부가 안내)는 「알림」 안으로 보낸다. 우선순위: 메일함 재연결 > 마지막 발송 실패.
  const reauthAlert = c.replyMailbox?.status === 'REAUTH_REQUIRED' && (
    <Alert key="reauth">
      <AlertTriangle aria-hidden />
      <AlertTitle>발신 메일함을 다시 연결해야 합니다</AlertTitle>
      <AlertDescription>
        {c.replyMailbox.emailAddress} 인증이 만료되어 지금은 발송되지 않습니다.{' '}
        <Link href={INQUIRY_SETTINGS_PATH} className="underline underline-offset-2">
          응대 설정에서 다시 연결
        </Link>
      </AlertDescription>
    </Alert>
  )
  const failedAlert = draft?.action?.status === 'FAILED' && !notice && (
    <Alert key="failed" variant="destructive">
      <AlertTriangle aria-hidden />
      <AlertTitle>마지막 발송에 실패했습니다</AlertTitle>
      <AlertDescription>{draft.action.error ?? '발송 채널 미연결'}</AlertDescription>
    </Alert>
  )
  const blockers = [reauthAlert, failedAlert].filter(Boolean)
  const hasLock = slackApproved || sending
  const topBlocker = hasLock ? null : (blockers[0] ?? null)
  const folded = [
    ...(hasLock ? blockers : blockers.slice(1)),
    c.triageState === 'FAILED' && (
      <Alert key="triage">
        <AlertTriangle aria-hidden />
        <AlertTitle>AI 분석에 실패했습니다</AlertTitle>
        <AlertDescription>
          직접 답장을 작성하거나, 아래 [초안 다시 만들기]로 다시 시도해 주세요.
        </AlertDescription>
      </Alert>
    ),
    expired && (
      <Alert key="expired">
        <AlertTriangle aria-hidden />
        <AlertTitle>초안이 만료되었습니다</AlertTitle>
        <AlertDescription>
          초안을 만든 지 72시간이 지났습니다. 내용을 확인해 그대로 발송하면 새 승인 요청이
          만들어집니다. [초안 다시 만들기]로 AI 초안을 새로 받을 수도 있습니다.
        </AlertDescription>
      </Alert>
    ),
  ].filter(Boolean)
  const categoryValue = c.activeCategories.some((k) => k.key === c.category)
    ? (c.category ?? undefined)
    : undefined

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-sm">답장 초안</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{statusText}</span>
          {c.triageState === 'FAILED' && (
            <Badge
              variant="outline"
              className="border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400"
            >
              분석 실패
            </Badge>
          )}
          {draft && draft.priorRefsCount > 0 && (
            <Badge variant="secondary">이전 문의 {draft.priorRefsCount}건 참고</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="space-y-1.5">
          <Label htmlFor="inq-category">분류</Label>
          <Select
            value={categoryValue}
            onValueChange={changeCategory}
            disabled={busy === 'category'}
          >
            <SelectTrigger id="inq-category" className="w-full sm:w-56">
              <SelectValue placeholder="미분류" />
            </SelectTrigger>
            <SelectContent>
              {c.activeCategories.map((k) => (
                <SelectItem key={k.key} value={k.key}>
                  {k.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {c.summary && (
          <div>
            <p className="mb-1 text-xs text-muted-foreground">AI 요약</p>
            <p>{c.summary}</p>
          </div>
        )}

        {notice && <NoticeAlert notice={notice} />}
        {slackApproved && (
          <Alert>
            <AlertTriangle aria-hidden />
            <AlertTitle>Slack에서 이미 승인됨</AlertTitle>
            <AlertDescription>이미 처리 중이라 여기서 고치거나 보낼 수 없습니다.</AlertDescription>
          </Alert>
        )}
        {unknownSend && <UnknownSendAlert c={c} busy={busy} onRecover={recover} />}
        {c.sendState === 'SENDING' && (
          <Alert>
            <AlertTriangle aria-hidden />
            <AlertTitle>발송 중입니다</AlertTitle>
            <AlertDescription>
              보내는 중이라 다시 보낼 수 없습니다. 잠시 뒤 새로고침해 주세요.
            </AlertDescription>
          </Alert>
        )}
        {topBlocker}

        {onHold && (
          <Alert>
            <PauseCircle aria-hidden />
            <AlertTitle>보류 중</AlertTitle>
            <AlertDescription>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <p>
                    사유: {c.holdReason}
                    {c.heldAt && ` · ${formatInquiryDateTime(c.heldAt)}`}
                  </p>
                  {purged ? (
                    <p>
                      원문이 보관 기한이 지나 파기되어 답장할 수 없어요 — 「답장 없이 완료」로
                      정리하세요
                    </p>
                  ) : (
                    c.rawRetentionUntil && (
                      <p>
                        원문 보관 기한 {new Date(c.rawRetentionUntil).toLocaleDateString('ko-KR')}
                      </p>
                    )
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => post('unhold', 'unhold', undefined, '보류를 풀었습니다')}
                >
                  {busy === 'unhold' && <Loader2 className="animate-spin" aria-hidden />}
                  보류 해제
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="inq-draft">답장 내용</Label>
          {warnings.length > 0 && (
            <Alert className="border-amber-200 bg-amber-50 text-amber-700 *:data-[slot=alert-description]:text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400 dark:*:data-[slot=alert-description]:text-amber-400">
              <AlertTriangle aria-hidden />
              <AlertTitle>확인이 필요한 내용</AlertTitle>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}
          <Textarea
            id="inq-draft"
            rows={10}
            value={body}
            maxLength={10000}
            disabled={locked}
            placeholder={
              draft
                ? undefined
                : 'AI 초안이 없습니다. 답장을 직접 작성해 주세요. (자주 쓰는 문구는 응대 설정의 답장 템플릿에 적어 둘 수 있습니다)'
            }
            onChange={(e) => setBody(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            <SenderLine c={c} />
          </p>
          <p className="text-xs text-muted-foreground">
            로고·하단 정보는 보낼 때 자동으로 붙습니다.{' '}
            <button
              type="button"
              className="underline underline-offset-2"
              disabled={body.trim() === ''}
              onClick={() => setPreviewOpen(true)}
            >
              메일 미리보기
            </button>
          </p>
        </div>

        <div className="sticky bottom-0 z-10 flex flex-col gap-2 border-t bg-card py-2 sm:flex-row sm:flex-wrap">
          <Button
            disabled={
              locked ||
              purged ||
              busy !== null ||
              body.trim() === '' ||
              (!!c.workdeckSender && (!c.workdeckSender.available || !c.workdeckSender.replyTo))
            }
            onClick={() => setConfirmOpen(true)}
          >
            {busy === 'send' && <Loader2 className="animate-spin" aria-hidden />}
            발송
          </Button>
          {!onHold && (
            <Button
              variant="outline"
              disabled={busy !== null || sending || slackApproved}
              onClick={() => (body !== initialBody(c) ? setRegenOpen(true) : void regenerate())}
            >
              {busy === 'regen' && <Loader2 className="animate-spin" aria-hidden />}
              초안 다시 만들기
            </Button>
          )}
          {!onHold && !purged && (
            <Button
              variant="ghost"
              disabled={busy !== null || sending || slackApproved}
              onClick={() => setHoldOpen(true)}
            >
              보류
            </Button>
          )}
          <Button
            variant="ghost"
            disabled={busy !== null || sending}
            onClick={() => setResolveOpen(true)}
          >
            답장 없이 완료
          </Button>
        </div>

        {folded.length > 0 && (
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="group">
                알림 {folded.length}건
                <ChevronDown
                  className="transition-transform group-data-[state=open]:rotate-180"
                  aria-hidden
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 space-y-3">{folded}</CollapsibleContent>
          </Collapsible>
        )}
      </CardContent>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>이 내용으로 답장을 보낼까요?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-left">
                <p>
                  {c.replyMailbox || c.workdeckSender ? (
                    <>
                      <SenderLine c={c} />
                      합니다.
                    </>
                  ) : (
                    '발신 메일함이 연결되지 않아 보내지 못할 수 있습니다.'
                  )}{' '}
                  보낸 뒤에는 되돌릴 수 없습니다.
                </p>
                {needsWarning && (
                  <div
                    role="alert"
                    className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
                  >
                    <p className="font-medium">확인이 필요한 내용이 있습니다</p>
                    {warnings.length > 0 ? (
                      <ul className="list-disc pl-4">
                        {warnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                    ) : (
                      <p>가격·납기 등 확인하지 못한 수치가 있을 수 있습니다. 전문을 읽어 주세요.</p>
                    )}
                  </div>
                )}
                <p className="max-h-48 overflow-y-auto rounded-md bg-muted/50 p-3 whitespace-pre-wrap text-foreground">
                  {body}
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'send'}>취소</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy === 'send'}
              onClick={(e) => {
                e.preventDefault()
                void send()
              }}
            >
              {busy === 'send' && <Loader2 className="animate-spin" aria-hidden />}
              보내기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={regenOpen} onOpenChange={setRegenOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>고친 내용이 사라집니다. 새 초안으로 바꿀까요?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction onClick={() => void regenerate()}>다시 만들기</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>메일 미리보기</DialogTitle>
            <DialogDescription>
              지금 편집 중인 본문이 이 모양으로 발송됩니다. 설정을 바꾸면 발송 전에 다시 승인해야
              합니다.
            </DialogDescription>
          </DialogHeader>
          {previewOpen && (
            <ReplyMailPreview context={c.mailPreview} body={body} className="h-[70vh]" />
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={holdOpen} onOpenChange={setHoldOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>보류</DialogTitle>
            <DialogDescription>
              답장을 바로 할 수 없는 문의를 따로 둡니다. 무엇을 기다리는지 남겨 주세요.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="inq-hold-note">이유 *</Label>
            <Textarea
              id="inq-hold-note"
              rows={3}
              maxLength={200}
              value={holdNote}
              onChange={(e) => setHoldNote(e.target.value)}
            />
            {holdNote.trim() === '' && (
              <p className="text-xs text-muted-foreground">이유를 입력해 주세요.</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHoldOpen(false)}>
              취소
            </Button>
            <Button
              disabled={holdNote.trim() === '' || busy !== null}
              onClick={async () => {
                const ok = await post('hold', 'hold', { reason: holdNote.trim() }, '보류했습니다')
                if (ok !== null) {
                  setHoldOpen(false)
                  setHoldNote('')
                }
              }}
            >
              {busy === 'hold' && <Loader2 className="animate-spin" aria-hidden />}
              보류하기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resolveOpen} onOpenChange={setResolveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>답장 없이 완료</DialogTitle>
            <DialogDescription>
              전화 등으로 이미 처리한 문의를 닫습니다. 이유를 한 줄 남겨 주세요.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="inq-resolve-note">이유 *</Label>
            <Input
              id="inq-resolve-note"
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolveOpen(false)}>
              취소
            </Button>
            <Button
              disabled={note.trim() === '' || busy !== null}
              onClick={async () => {
                const ok = await post(
                  'resolve',
                  'resolve',
                  { note: note.trim() },
                  '완료 처리했습니다'
                )
                if (ok !== null) setResolveOpen(false)
              }}
            >
              {busy === 'resolve' && <Loader2 className="animate-spin" aria-hidden />}
              완료
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function NoticeAlert({ notice }: { notice: Notice }) {
  return (
    <Alert variant={notice.tone === 'error' ? 'destructive' : 'default'}>
      <AlertTriangle aria-hidden />
      <AlertTitle>{notice.title}</AlertTitle>
      <AlertDescription>{notice.text}</AlertDescription>
    </Alert>
  )
}
