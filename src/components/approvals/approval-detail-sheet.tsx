'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from '@/components/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useCurrentSpace } from '@/hooks/use-current-space'
import { ExpiryCountdown } from './expiry-countdown'
import { OsmuReviewSection } from './osmu-review-section'
import { DECK_LABELS, SOURCE_LABELS, STATUS_LABELS, type AgentPendingActionDTO } from './types'

type ApprovalDetailSheetProps = {
  action: AgentPendingActionDTO | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 사전 조회된 사용자의 space 역할 — ADMIN/OWNER만 승인·거부 가능(기본 requiredRole 가정) */
  canDecide: boolean
  /** 선택한 Space에서 보는 사람의 역할 — requiredRole=OWNER 액션은 OWNER만 승인 버튼 활성 */
  viewerRole: string | null
  onDecided: () => void
}

// object를 키-값 목록으로 평탄화(1depth). 중첩 객체는 JSON 문자열로 표시.
function toEntries(value: unknown): Array<[string, string]> {
  if (!value || typeof value !== 'object') return []
  return Object.entries(value as Record<string, unknown>).map(([key, v]) => {
    if (v === null || v === undefined) return [key, '-']
    if (typeof v === 'object') return [key, JSON.stringify(v)]
    return [key, String(v)]
  })
}

// 실제 실행될 파라미터 표시 — 평평한 객체는 키-값 목록, 중첩은 들여쓴 JSON.
// 값은 React 텍스트 노드로만 렌더링한다(HTML로 해석하지 않음). 서버가 비밀 값을 미리 가린다.
function isFlatObject(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((v) => v === null || typeof v !== 'object')
  )
}

function ExpandableText({ text, limit }: { text: string; limit: number }) {
  const [expanded, setExpanded] = useState(false)
  const isLong = text.length > limit
  return (
    <>
      {isLong && !expanded ? `${text.slice(0, limit)}…` : text}
      {isLong && (
        <button
          type="button"
          className="ml-1 font-sans text-xs text-primary underline"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '접기' : '전체 보기'}
        </button>
      )}
    </>
  )
}

function ParamsView({ payload }: { payload: unknown }) {
  if (payload == null || (isFlatObject(payload) && Object.keys(payload).length === 0)) {
    return <p className="text-sm text-muted-foreground">파라미터가 없습니다</p>
  }
  if (isFlatObject(payload)) {
    return (
      <dl className="space-y-1 rounded-md border p-3 text-sm">
        {Object.entries(payload).map(([key, v]) => {
          const text = v == null ? '-' : String(v)
          // 게시물 본문처럼 길거나 여러 줄인 값은 승인자가 끝까지 읽을 수 있게 줄바꿈을 살려 아래에 둔다.
          if (text.length > 200 || text.includes('\n')) {
            return (
              <div key={key} className="space-y-1">
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="max-h-96 overflow-y-auto rounded bg-muted/40 p-2 break-words whitespace-pre-wrap text-foreground">
                  {text}
                </dd>
              </div>
            )
          }
          return (
            <div key={key} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted-foreground">{key}</dt>
              <dd className="text-right break-all text-foreground">{text}</dd>
            </div>
          )
        })}
      </dl>
    )
  }
  return (
    <pre className="overflow-x-auto rounded-md border p-3 text-xs break-all whitespace-pre-wrap">
      <ExpandableText text={JSON.stringify(payload, null, 2)} limit={1500} />
    </pre>
  )
}

export function ApprovalDetailSheet({
  action,
  open,
  onOpenChange,
  canDecide,
  viewerRole,
  onDecided,
}: ApprovalDetailSheetProps) {
  const [isDeciding, setIsDeciding] = useState(false)
  const current = useCurrentSpace()
  const [outcomeNote, setOutcomeNote] = useState<{
    kind: 'executed' | 'failed' | 'conflict' | 'expired'
    message: string
  } | null>(null)

  if (!action) return null
  // 승인 대상은 action.spaceId — 현재 Space 와 같을 때만 이름을 붙인다(다르면 기본 문구).
  const spaceName = current?.id === action.spaceId ? current.name : null

  const beforeEntries = toEntries(action.beforeState)
  // OSMU 발행 요청에서 온 게시 제안이면 소재 근거·사진 썸네일을 함께 보여준다.
  const osmu =
    action.actionType === 'sales-content.post.publish' &&
    typeof (action.payload as { requestId?: unknown } | null)?.requestId === 'string'
      ? (action.payload as { requestId: string; photos?: { slot: number; copyId: string }[] })
      : null
  const isPending = action.status === 'PENDING'
  const reviewOnly = isPending ? (action.reviewOnlyPath ?? null) : null
  // 지출 한도 초과 등 OWNER가 필요한 액션 — 거부는 기본 역할로 가능하므로 승인 버튼만 막는다.
  const needsOwner = action.requiredRole === 'OWNER' && viewerRole !== 'OWNER'

  // 목록 갱신 + 사이드바 배지 갱신(별도 컴포넌트 트리라 커스텀 이벤트로 신호).
  function notifyDecided() {
    onDecided()
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('workdeck:approvals-changed'))
    }
  }

  async function decide(decision: 'approve' | 'reject') {
    if (!action || isDeciding) return
    setIsDeciding(true)
    setOutcomeNote(null)

    try {
      const res = await fetch(`/api/agent/actions/${action.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: decision }),
      })

      const data = await res.json().catch(() => null)
      const outcome = data?.outcome

      if (res.status === 403) {
        toast.error(outcome?.message ?? data?.error ?? '권한이 없습니다.')
        return
      }

      if (outcome?.status === 'EXPIRED') {
        setOutcomeNote({
          kind: 'expired',
          message: outcome.message ?? '승인 유효기간이 지난 액션입니다.',
        })
        toast.error('승인 유효기간이 지났습니다')
        notifyDecided()
        return
      }

      if (res.status === 409 || outcome?.status === 'CONFLICT') {
        setOutcomeNote({ kind: 'conflict', message: '이미 처리되었습니다.' })
        toast.info('이미 처리된 액션입니다')
        notifyDecided()
        return
      }

      // 402 = 구독 만료로 실행 차단. 액션은 PENDING으로 남으므로 목록을 갱신하지 않는다.
      if (outcome?.status === 'BLOCKED') {
        const message = outcome.message ?? '구독이 만료되어 조회만 가능합니다'
        setOutcomeNote({ kind: 'failed', message })
        toast.error(message)
        return
      }

      if (!res.ok) {
        toast.error('처리에 실패했습니다')
        return
      }

      if (outcome?.status === 'EXECUTED') {
        setOutcomeNote({
          kind: 'executed',
          message: outcome.result ? JSON.stringify(outcome.result) : '실행이 완료되었습니다.',
        })
        toast.success('승인 후 실행이 완료되었습니다')
      } else if (outcome?.status === 'FAILED') {
        setOutcomeNote({
          kind: 'failed',
          message: outcome.error ?? '실행 중 오류가 발생했습니다.',
        })
        toast.error('실행에 실패했습니다')
      } else if (outcome?.status === 'REJECTED') {
        toast.success('거부되었습니다')
      }

      notifyDecided()
    } catch {
      toast.error('네트워크 오류가 발생했습니다')
    } finally {
      setIsDeciding(false)
    }
  }

  const decideButtons = (
    <>
      <Button
        variant="outline"
        className="flex-1"
        disabled={!canDecide || isDeciding || !isPending}
        onClick={() => decide('reject')}
      >
        {spaceName ? `「${spaceName}」에서 거부` : '거부'}
      </Button>
      {reviewOnly ? (
        // 전문 확인이 필요한 액션 — 이 시트는 전문을 다 보여주지 못해 전용 화면에서만 승인(발송)한다
        <Button asChild className="flex-1">
          <a href={reviewOnly}>문의 화면에서 전문 확인 후 발송</a>
        </Button>
      ) : (
        <Button
          className="flex-1"
          disabled={!canDecide || needsOwner || isDeciding || !isPending}
          onClick={() => decide('approve')}
        >
          {spaceName ? `「${spaceName}」에서 승인` : '승인'}
        </Button>
      )}
    </>
  )

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex flex-col sm:max-w-xl">
        <SheetHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{DECK_LABELS[action.deckKey] ?? action.deckKey}</Badge>
            <Badge variant="secondary" className="max-w-full break-all whitespace-normal">
              {action.actionType}
            </Badge>
            <Badge>{STATUS_LABELS[action.status]}</Badge>
          </div>
          <SheetTitle>{action.summary}</SheetTitle>
          <SheetDescription>
            {action.actorLabel} · {SOURCE_LABELS[action.source]}
            {isPending && (
              <>
                {' · '}
                <ExpiryCountdown expiresAt={action.expiresAt} />
              </>
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-4">
          {beforeEntries.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-foreground">변경 전 (beforeState)</h3>
              <dl className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm">
                {beforeEntries.map(([key, value]) => (
                  <div key={key} className="flex justify-between gap-4">
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="text-right break-all text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-sm font-semibold text-foreground">
              {beforeEntries.length > 0 ? '변경 후 (요청 내용)' : '요청 내용'}
            </h3>
            <ParamsView payload={action.payload} />
          </section>

          {osmu && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-foreground">소재·사진 확인</h3>
              <OsmuReviewSection requestId={osmu.requestId} photos={osmu.photos ?? []} />
            </section>
          )}

          {(action.spendKrw != null || action.requiredRole) && (
            <dl className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm">
              {action.spendKrw != null && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">지출 금액</dt>
                  <dd className="text-foreground">{action.spendKrw.toLocaleString('ko-KR')}원</dd>
                </div>
              )}
              {action.requiredRole && (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted-foreground">승인 필요 역할</dt>
                  <dd className="text-foreground">{action.requiredRole}</dd>
                </div>
              )}
            </dl>
          )}

          {action.status === 'EXECUTED' && action.result != null && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-foreground">실행 결과</h3>
              <pre className="overflow-x-auto rounded-md border bg-muted/30 p-3 text-xs">
                {JSON.stringify(action.result, null, 2)}
              </pre>
            </section>
          )}

          {(action.status === 'FAILED' || action.status === 'REJECTED') && action.error && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-destructive">
                {action.status === 'FAILED' ? '실패 사유' : '거절 사유'}
              </h3>
              <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {action.error}
              </p>
            </section>
          )}

          {outcomeNote && <div className={cnOutcome(outcomeNote.kind)}>{outcomeNote.message}</div>}
        </div>

        <Separator />
        {canDecide && needsOwner && isPending && (
          <p className="px-4 text-sm text-amber-700">
            {action.spendKrw != null
              ? 'OWNER 승인 필요 — 지출 한도를 넘는 액션은 회사 대표 계정(OWNER)만 승인할 수 있습니다.'
              : 'OWNER 승인 필요 — 이 요청은 회사 대표 계정(OWNER)만 승인할 수 있습니다.'}
          </p>
        )}
        {/* 모바일은 시트 폭이 좁아 「공간명」 버튼 두 개가 한 줄에 안 들어간다 — 세로로 쌓고 승인을 위에 둔다. */}
        <SheetFooter className="flex-col-reverse sm:flex-row">
          {canDecide ? (
            decideButtons
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex flex-1 flex-col-reverse gap-2 sm:flex-row">
                  {decideButtons}
                </div>
              </TooltipTrigger>
              <TooltipContent>승인하려면 ADMIN 권한이 필요합니다</TooltipContent>
            </Tooltip>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

function cnOutcome(kind: 'executed' | 'failed' | 'conflict' | 'expired') {
  const base = 'rounded-md border p-3 text-sm'
  if (kind === 'executed') return `${base} border-emerald-300 bg-emerald-50 text-emerald-700`
  if (kind === 'failed') return `${base} border-destructive/30 bg-destructive/5 text-destructive`
  return `${base} border-amber-300 bg-amber-50 text-amber-700`
}
