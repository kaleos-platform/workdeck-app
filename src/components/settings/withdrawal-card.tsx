'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { fetchWithMfa, redirectIfMfaRequired } from '@/lib/auth/mfa-client'
import { CONTACT_EMAIL } from '@/lib/marketing/company'
import {
  WITHDRAWAL_GRACE_DAYS,
  WITHDRAWAL_REASONS,
  type WithdrawalReason,
} from '@/lib/account/withdrawal-reasons'

type SpaceRef = { id: string; name: string }
type PaidSpace = SpaceRef & {
  deckNames: string[]
  periodEnd: string | null
  pending: boolean
}
type Check =
  | { ok: true; deleteSpaces: SpaceRef[]; keepSpaces: SpaceRef[] }
  | { ok: false; reason: 'PAID'; paidSpaces: PaidSpace[] }
  | { ok: false; reason: 'SOLE_OWNER'; blockingSpaces: SpaceRef[] }
  | {
      ok: false
      reason: 'REORDER_PLAN'
      blockingReorderPlans: { id: string; spaceId: string; spaceName: string }[]
    }
  | { ok: false; reason: 'BILLING'; blockingSpaces?: SpaceRef[] }
  | { ok: false; reason: 'OPERATOR' | 'NOT_FOUND' | 'MEMBERSHIP_CHANGED' | 'FK' }
type State = { enabled: false } | { enabled: true; graceDays: number; check: Check }

const NET_ERR = '네트워크 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.'
const CONFIRM_WORD = '탈퇴'
const NO_REASON = 'none'

const dateText = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' }) : null

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400">
      {children}
    </div>
  )
}

function BlockedBody({ check }: { check: Exclude<Check, { ok: true }> }) {
  if (check.reason === 'PAID') {
    return (
      <>
        <Notice>
          <p>유료 구독이 있거나 결제가 처리 중인 작업 공간이 있습니다.</p>
          <ul className="list-inside list-disc">
            {check.paidSpaces.map((s) => (
              <li key={s.id}>
                「{s.name}」{s.deckNames.length > 0 && ` — ${s.deckNames.join(' · ')}`}
                {s.periodEnd && ` (이용 종료 ${dateText(s.periodEnd)})`}
                {s.pending && ' · 결제 처리 중'}
              </li>
            ))}
          </ul>
          <p>구독을 해지하면 이용 기간이 끝난 뒤 탈퇴할 수 있습니다.</p>
        </Notice>
        <Button variant="outline" className="h-11 w-full sm:h-9 sm:w-auto" asChild>
          <Link href="/settings/billing">구독 관리로 이동</Link>
        </Button>
      </>
    )
  }
  if (check.reason === 'SOLE_OWNER' || check.reason === 'REORDER_PLAN') {
    const names =
      check.reason === 'SOLE_OWNER'
        ? check.blockingSpaces.map((s) => s.name)
        : [...new Set(check.blockingReorderPlans.map((p) => p.spaceName))]
    return (
      <>
        <Notice>
          {check.reason === 'SOLE_OWNER' ? (
            <>
              <p>
                다른 멤버가 있는 {names.map((n) => `「${n}」`).join(' ')} 작업 공간의 유일한
                소유자입니다.
              </p>
              <p>다른 멤버에게 소유자 권한을 넘긴 뒤 탈퇴할 수 있습니다.</p>
            </>
          ) : (
            <>
              <p>
                {names.map((n) => `「${n}」`).join(' ')} 작업 공간에 내가 만든 발주 계획이 남아
                있습니다.
              </p>
              <p>발주 계획을 정리하거나 다른 담당자에게 넘긴 뒤 탈퇴할 수 있습니다.</p>
            </>
          )}
        </Notice>
        <Button variant="outline" className="h-11 w-full sm:h-9 sm:w-auto" asChild>
          <Link href="/settings/members">멤버 관리로 이동</Link>
        </Button>
      </>
    )
  }
  return (
    <Notice>
      <p>
        지금은 탈퇴를 신청할 수 없는 계정입니다. 자세한 내용은 {CONTACT_EMAIL} 로 문의해 주세요.
      </p>
    </Notice>
  )
}

/**
 * 계정 설정 맨 아래 「회원 탈퇴」 구역. 서버 스위치가 꺼져 있으면 아무것도 그리지 않는다.
 * 신청하면 서버가 전 기기 로그아웃까지 하므로 /withdrawn 으로 전체 이동한다.
 */
export function WithdrawalCard() {
  const [state, setState] = useState<State | null>(null)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string>(NO_REASON)
  const [confirmText, setConfirmText] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/withdrawal')
      if (!res.ok) return setState(null)
      setState(await res.json())
    } catch {
      setState(null)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  if (!state?.enabled) return null
  const { check, graceDays } = state

  function onOpenChange(next: boolean) {
    if (pending) return
    setOpen(next)
    if (!next) {
      setReason(NO_REASON)
      setConfirmText('')
      setError(null)
    }
  }

  async function submit() {
    setPending(true)
    setError(null)
    try {
      const res = await fetchWithMfa('/api/account/withdrawal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirm: CONFIRM_WORD,
          ...(reason !== NO_REASON && { reason }),
        }),
      })
      if (await redirectIfMfaRequired(res)) return
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        setError(body?.message ?? '탈퇴 신청을 처리하지 못했습니다')
        // 그사이 구독·소유 상태가 바뀐 경우 — 안내를 최신으로 바꾼다.
        if (res.status === 409) {
          await load()
          setOpen(false)
        }
        return
      }
      // 서버가 이미 로그아웃했다 — 클라이언트 상태 없이 안내 페이지로 전체 이동한다.
      const until = typeof body?.purgeEligibleAt === 'string' ? body.purgeEligibleAt : ''
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- 세션이 끝났으므로 앱 상태를 버리는 전체 이동이 필요하다
      window.location.href = `/withdrawn${until ? `?until=${encodeURIComponent(until)}` : ''}`
    } catch {
      setError(NET_ERR)
    } finally {
      setPending(false)
    }
  }

  return (
    <Card className="border-red-200 dark:border-red-900">
      <CardHeader>
        <CardTitle>회원 탈퇴</CardTitle>
        <CardDescription>
          탈퇴하면 바로 로그인할 수 없고, {graceDays}일 뒤 계정과 혼자 쓰는 작업 공간의 데이터가
          삭제됩니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {check.ok ? (
          <Button
            variant="outline"
            className="h-11 w-full border-red-200 text-destructive hover:text-destructive sm:h-9 sm:w-auto dark:border-red-900"
            onClick={() => setOpen(true)}
          >
            회원 탈퇴
          </Button>
        ) : (
          <BlockedBody check={check} />
        )}
      </CardContent>

      {check.ok && (
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>회원 탈퇴</DialogTitle>
              <DialogDescription>
                신청 즉시 로그인할 수 없게 되고, {graceDays}일 뒤 아래 내용이 삭제됩니다.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 text-sm">
              <section className="space-y-1">
                <h3 className="font-medium">삭제되는 것 (탈퇴 {WITHDRAWAL_GRACE_DAYS}일 뒤)</h3>
                <ul className="list-inside list-disc text-muted-foreground">
                  <li>로그인 계정</li>
                  {check.deleteSpaces.map((s) => (
                    <li key={s.id}>혼자 쓰는 작업 공간 「{s.name}」과 그 안의 모든 데이터</li>
                  ))}
                </ul>
              </section>
              {check.keepSpaces.length > 0 && (
                <section className="space-y-1">
                  <h3 className="font-medium">남는 것</h3>
                  <ul className="list-inside list-disc text-muted-foreground">
                    {check.keepSpaces.map((s) => (
                      <li key={s.id}>
                        「{s.name}」 — 다른 소유자가 있어 공간은 그대로 남고, 내 멤버 자격만
                        빠집니다
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <section className="space-y-1">
                <h3 className="font-medium">법령·정책에 따라 보관되는 것</h3>
                <ul className="list-inside list-disc text-muted-foreground">
                  <li>결제 기록(주문번호·금액·카드 끝 4자리·결제 안내 이메일): 5년</li>
                  <li>체험 중복 방지용 이메일 암호화값·체험한 업무: 3년</li>
                </ul>
              </section>

              <div className="rounded-md border-l-2 bg-muted/50 p-3 text-muted-foreground">
                {graceDays}일 안에 마음이 바뀌면 {CONTACT_EMAIL} 로 가입한 이메일에서 알려 주세요.
                계정을 그대로 되돌려 드립니다.
              </div>

              <div className="space-y-1.5">
                <label htmlFor="withdrawal-reason" className="font-medium">
                  탈퇴 이유 (선택)
                </label>
                <Select value={reason} onValueChange={setReason}>
                  <SelectTrigger id="withdrawal-reason" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_REASON}>선택 안 함</SelectItem>
                    {(Object.keys(WITHDRAWAL_REASONS) as WithdrawalReason[]).map((k) => (
                      <SelectItem key={k} value={k}>
                        {WITHDRAWAL_REASONS[k]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">운영 개선용으로만 저장합니다.</p>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="withdrawal-confirm" className="font-medium">
                  확인을 위해 「{CONFIRM_WORD}」를 입력하세요
                </label>
                <Input
                  id="withdrawal-confirm"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  autoComplete="off"
                  className="h-11 sm:h-9"
                />
              </div>

              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                2단계 인증을 쓰는 계정은 신청 전에 인증 코드를 한 번 더 묻습니다.
              </p>
            </div>

            <DialogFooter className="gap-2">
              <Button
                variant="outline"
                className="h-11 w-full sm:h-9 sm:w-auto"
                disabled={pending}
                onClick={() => onOpenChange(false)}
              >
                취소
              </Button>
              <Button
                variant="destructive"
                className="h-11 w-full sm:h-9 sm:w-auto"
                disabled={confirmText.trim() !== CONFIRM_WORD || pending}
                onClick={submit}
              >
                {pending && <Loader2 className="size-4 animate-spin" />}
                탈퇴 신청
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  )
}
