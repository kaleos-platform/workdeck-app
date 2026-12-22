'use client'

import { Fragment, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowRight, ChevronRight, Loader2, TriangleAlert, Info } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import {
  SELLER_HUB_SHIPPING_CHANNEL_ORDERS_PATH as PAGE,
  SELLER_HUB_SHIPPING_ORDERS_PATH,
  SELLER_HUB_SHIPPING_REGISTRATION_PATH,
} from '@/lib/deck-routes'
import { cn } from '@/lib/utils'
import type { AckView, LineView, RowView, TodoView } from '@/lib/channel-orders/todo-view'

const GROUP_SHORT: Record<string, string> = {
  B: '배송 등록 안 됨',
  X: '교환 재발송',
  R: '반품 확인',
  E: '송장 미입력',
  A: '수량·주문 불일치',
  D: '취소인데 남음',
  OLD: '오래된 미처리',
}
const GROUP_LINK: Record<string, { href: string; label: string } | undefined> = {
  B: { href: SELLER_HUB_SHIPPING_REGISTRATION_PATH, label: '배송 등록하러 가기' },
  E: { href: SELLER_HUB_SHIPPING_ORDERS_PATH, label: '배송 데이터 열기' },
  A: { href: SELLER_HUB_SHIPPING_ORDERS_PATH, label: '배송 데이터 열기' },
  D: { href: SELLER_HUB_SHIPPING_ORDERS_PATH, label: '배송 데이터 열기' },
}
const ACKABLE = new Set(['B', 'X', 'R', 'E', 'OLD'])
const CLAIM_GROUPS = new Set(['X', 'R'])
const REASON_LABEL: Record<string, string> = {
  FACTORY_DIRECT: '공장 직출고',
  TEST: '테스트·더미 주문',
  CLAIM_CHECKED: '교환·반품 처리 확인함',
  OTHER: '기타',
}
const CATEGORY: Record<LineView['category'], { label: string; cls: string }> = {
  OTHER: {
    label: '처리 전',
    cls: 'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-400',
  },
  SHIPPED: {
    label: '출고됨',
    cls: 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950 dark:border-emerald-800 dark:text-emerald-400',
  },
  CANCELLED: { label: '취소', cls: 'text-muted-foreground' },
}

/** 「교환 배송 등록」 링크 — 등록 화면이 같은 규칙으로 검증한다(parseExchangePrefill). 개인정보는 싣지 않는다. */
export function exchangeRegisterHref(r: RowView): string {
  const q = new URLSearchParams({ exchange: '1', ch: r.channelId, orig: r.lineKey ?? r.ref })
  const name = [r.productName, r.optionText].filter(Boolean).join(' ')
  if (name) q.set('name', name.slice(0, 200))
  if (r.quantity != null) q.set('qty', String(r.quantity))
  if (r.optionId) q.set('opt', r.optionId)
  if (r.shippingMethodId) q.set('method', r.shippingMethodId)
  return `${SELLER_HUB_SHIPPING_REGISTRATION_PATH}?${q}`
}

const KST = 9 * 3_600_000
const kst = (iso: string) => new Date(new Date(iso).getTime() + KST)
const pad = (n: number) => String(n).padStart(2, '0')
const md = (iso: string | null) =>
  iso ? `${pad(kst(iso).getUTCMonth() + 1)}-${pad(kst(iso).getUTCDate())}` : '-'
const hm = (iso: string) => `${pad(kst(iso).getUTCHours())}:${pad(kst(iso).getUTCMinutes())}`
const ago = (from: string, now: string) => {
  const ms = Math.max(0, new Date(now).getTime() - new Date(from).getTime())
  return ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)}시간` : `${Math.floor(ms / 86_400_000)}일`
}

const CLAIM_BADGE =
  'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950 dark:border-amber-800 dark:text-amber-400'

function StatusBadge({ line, claim }: { line: LineView; claim?: boolean }) {
  if (claim && /\/ *(EXCHANGE|RETURN)/i.test(line.rawStatus)) {
    const label = /\/ *EXCHANGE/i.test(line.rawStatus) ? '교환 진행' : '반품 진행'
    return (
      <Badge variant="outline" className={cn('font-normal', CLAIM_BADGE)} title={line.rawStatus}>
        {label}
      </Badge>
    )
  }
  const c = CATEGORY[line.category]
  return (
    <Badge variant="outline" className={cn('font-normal', c.cls)} title={line.rawStatus}>
      {c.label}
    </Badge>
  )
}

/** 항목 아래 한 줄 안내 — 출고 기한 경과, 등록 수량 차이, 채널 주문 없음. */
function notes(row: RowView, groupId: string, now: string): string[] {
  const out: string[] = []
  if (groupId === 'E')
    out.push(row.dueAt ? `출고 기한 ${ago(row.dueAt, now)} 지남` : '출고 기한 지남')
  if (row.overdueAt) out.push(`출고 기한 ${ago(row.overdueAt, now)} 지남`)
  if (row.code === 'excel_missing_in_obs')
    out.push(`채널 주문에 없음${row.registered != null ? ` · 등록 ${row.registered}개` : ''}`)
  if (row.code === 'exchange' && row.registered)
    out.push(`교환 ${row.channelQty}개 중 ${row.registered}개만 등록됨`)
  if (row.code === 'qty_lt_excel') out.push(`등록 ${row.registered}개 · 채널 ${row.channelQty}개`)
  return out
}

/** 교환·반품 묶음 안내 한 줄(ⓘ) — 사람이 3PL 쪽 처리를 확인하도록 */
function info(row: RowView, groupId: string): string | null {
  if (groupId === 'X')
    return '교환 배송을 등록하세요. 위킵 출고 주문이면 원 주문 환불은 위킵에 등록하세요.'
  if (groupId === 'R')
    return row.code === 'exchange_3pl'
      ? 'N배송 교환은 위킵에서 처리합니다. 위킵에 처리됐는지 확인한 뒤 처리 완료를 누르세요.'
      : '3PL(위킵·N배송) 출고 주문이면 위킵에 환불이 등록됐는지 확인한 뒤 처리 완료를 누르세요.'
  return null
}

function ChannelName({ row }: { row: RowView }) {
  return row.adminUrl ? (
    <a
      href={row.adminUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="underline-offset-2 hover:underline"
      title="채널 관리자 열기"
    >
      {row.channel}
    </a>
  ) : (
    <>{row.channel}</>
  )
}

function ProductText({ line, row }: { line?: LineView; row: RowView }) {
  const name = line ? line.productName : (row.productName ?? '-')
  const text = line?.optionText ? `${name} · ${line.optionText}` : name
  return (
    <span className="block truncate" title={text}>
      {text}
    </span>
  )
}

function ItemsTable({
  rows,
  groupId,
  now,
  onAck,
}: {
  rows: RowView[]
  groupId: string
  now: string
  onAck: (r: RowView, groupId: string) => void
}) {
  const ackable = ACKABLE.has(groupId)
  const claim = CLAIM_GROUPS.has(groupId)
  return (
    <Table className="hidden table-fixed sm:table">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[110px]">채널</TableHead>
          <TableHead className="w-[150px]">주문번호</TableHead>
          <TableHead>상품 · 옵션</TableHead>
          <TableHead className="w-[56px] text-right">수량</TableHead>
          <TableHead className="w-[64px]">결제</TableHead>
          <TableHead className="w-[84px]">채널 상태</TableHead>
          <TableHead className="w-[56px]">송장</TableHead>
          <TableHead className="w-[64px]">발송일</TableHead>
          <TableHead className={groupId === 'X' ? 'w-[220px]' : 'w-[100px]'}>
            <span className="sr-only">처리</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => {
          const lines: Array<LineView | undefined> = r.lines.length ? r.lines : [undefined]
          const sub = notes(r, groupId, now)
          const hint = info(r, groupId)
          return (
            <Fragment key={r.fullKey}>
              {lines.map((l, i) => (
                <TableRow key={i} className={cn(i > 0 && 'border-t-0', sub.length && 'border-b-0')}>
                  <TableCell className="truncate">{i === 0 && <ChannelName row={r} />}</TableCell>
                  <TableCell className="truncate tabular-nums" title={r.ref}>
                    {i === 0 && r.ref}
                  </TableCell>
                  <TableCell>
                    <ProductText line={l} row={r} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{l?.quantity ?? ''}</TableCell>
                  <TableCell className="tabular-nums">{md(l?.paidAt ?? r.paidAt)}</TableCell>
                  <TableCell>{l && <StatusBadge line={l} claim={claim} />}</TableCell>
                  <TableCell>{l ? (l.hasTracking ? '있음' : '없음') : ''}</TableCell>
                  <TableCell className="tabular-nums">{l ? md(l.dispatchedAt) : ''}</TableCell>
                  <TableCell>
                    {i === 0 && (
                      <div className="flex justify-end gap-2">
                        {groupId === 'X' && (
                          <Button asChild size="sm">
                            <Link href={exchangeRegisterHref(r)}>교환 배송 등록</Link>
                          </Button>
                        )}
                        {ackable && (
                          <Button size="sm" variant="outline" onClick={() => onAck(r, groupId)}>
                            처리 완료
                          </Button>
                        )}
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
              {sub.length > 0 && (
                <TableRow className={hint ? 'border-b-0' : undefined}>
                  <TableCell />
                  <TableCell colSpan={8} className="pt-0 text-xs text-red-600 dark:text-red-400">
                    <TriangleAlert className="mr-1 inline size-3" aria-hidden />
                    {sub.join(' · ')}
                  </TableCell>
                </TableRow>
              )}
              {hint && (
                <TableRow>
                  <TableCell />
                  <TableCell colSpan={8} className="pt-0 text-xs text-muted-foreground">
                    <Info className="mr-1 inline size-3" aria-hidden />
                    {hint}
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          )
        })}
      </TableBody>
    </Table>
  )
}

function ItemsList({
  rows,
  groupId,
  now,
  onAck,
}: {
  rows: RowView[]
  groupId: string
  now: string
  onAck: (r: RowView, groupId: string) => void
}) {
  const ackable = ACKABLE.has(groupId)
  const claim = CLAIM_GROUPS.has(groupId)
  return (
    <ul className="divide-y rounded-md border sm:hidden">
      {rows.map((r) => {
        const sub = notes(r, groupId, now)
        const hint = info(r, groupId)
        return (
          <li key={r.fullKey} className="space-y-1.5 p-3 text-sm">
            <p className="font-medium">
              <ChannelName row={r} /> · <span className="tabular-nums">{r.ref}</span>
            </p>
            {(r.lines.length ? r.lines : [undefined]).map((l, i) => (
              <div key={i} className="space-y-0.5">
                <p className="break-words">
                  {l
                    ? l.optionText
                      ? `${l.productName} · ${l.optionText}`
                      : l.productName
                    : (r.productName ?? '-')}
                  {l && <span className="tabular-nums"> ×{l.quantity}</span>}
                </p>
                {l && (
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <span className="tabular-nums">결제 {md(l.paidAt)}</span>
                    <StatusBadge line={l} claim={claim} />
                    <span>송장 {l.hasTracking ? '있음' : '없음'}</span>
                    {l.dispatchedAt && (
                      <span className="tabular-nums">발송 {md(l.dispatchedAt)}</span>
                    )}
                  </p>
                )}
              </div>
            ))}
            {sub.length > 0 && (
              <p className="text-xs text-red-600 dark:text-red-400">
                <TriangleAlert className="mr-1 inline size-3" aria-hidden />
                {sub.join(' · ')}
              </p>
            )}
            {hint && (
              <p className="text-xs text-muted-foreground">
                <Info className="mr-1 inline size-3" aria-hidden />
                {hint}
              </p>
            )}
            {groupId === 'X' && (
              <Button asChild className="h-11 w-full">
                <Link href={exchangeRegisterHref(r)}>교환 배송 등록</Link>
              </Button>
            )}
            {ackable && (
              <div className={groupId === 'X' ? undefined : 'flex justify-end'}>
                <Button
                  variant="outline"
                  className={cn('h-11', groupId === 'X' && 'w-full')}
                  onClick={() => onAck(r, groupId)}
                >
                  처리 완료
                </Button>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function AckDialog({
  target,
  onClose,
}: {
  target: { row: RowView; groupId: string } | null
  onClose: () => void
}) {
  const router = useRouter()
  const claim = !!target && CLAIM_GROUPS.has(target.groupId)
  const [reason, setReason] = useState(claim ? 'CLAIM_CHECKED' : 'FACTORY_DIRECT')
  const [memo, setMemo] = useState('')
  const [busy, setBusy] = useState(false)
  const needMemo = reason === 'OTHER' && !memo.trim()

  async function submit() {
    if (!target) return
    setBusy(true)
    try {
      const res = await fetch('/api/sh/shipping/channel-order-acks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: target.row.channelId,
          orderKey: target.row.orderKey,
          group: target.groupId,
          reason,
          memo: memo.trim() || undefined,
        }),
      })
      const body = (await res.json().catch(() => ({}))) as { message?: string }
      if (!res.ok) {
        toast.error(body.message ?? '처리 완료에 실패했습니다')
        if (res.status === 409) router.refresh()
        return
      }
      toast.success('처리 완료 — Slack 알림에서도 빠집니다')
      setMemo('')
      setReason(claim ? 'CLAIM_CHECKED' : 'FACTORY_DIRECT')
      onClose()
      router.refresh()
    } catch {
      toast.error('처리 완료에 실패했습니다')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>처리 완료</DialogTitle>
          <DialogDescription>
            {claim
              ? `${target?.row.ref} 주문의 교환·반품을 확인한 것으로 표시합니다.`
              : `${target?.row.ref} 주문을 워크덱 밖에서 처리한 주문으로 표시합니다.`}{' '}
            이 목록과 Slack 알림에서 빠지고, 재고·배송 데이터는 바뀌지 않습니다.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Select value={reason} onValueChange={setReason}>
            <SelectTrigger className="w-full" aria-label="사유">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(REASON_LABEL)
                .filter(([v]) =>
                  claim ? v === 'CLAIM_CHECKED' || v === 'OTHER' : v !== 'CLAIM_CHECKED'
                )
                .map(([v, l]) => (
                  <SelectItem key={v} value={v}>
                    {l}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <Textarea
            value={memo}
            maxLength={200}
            onChange={(e) => setMemo(e.target.value)}
            placeholder={`메모${reason === 'OTHER' ? '(필수)' : '(선택)'} — 고객 이름·연락처는 적지 마세요`}
            aria-label="메모"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            취소
          </Button>
          <Button onClick={submit} disabled={busy || needMemo}>
            {busy && <Loader2 className="animate-spin" />}
            처리 완료
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AckedSection({ acked }: { acked: AckView[] }) {
  const router = useRouter()
  const [busyId, setBusyId] = useState<string | null>(null)
  if (!acked.length) return null

  async function revert(id: string) {
    setBusyId(id)
    try {
      const res = await fetch(`/api/sh/shipping/channel-order-acks?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string }
        toast.error(body.message ?? '되돌리지 못했습니다')
      } else toast.success('되돌렸습니다 — 다시 할 일에 나옵니다')
      router.refresh()
    } catch {
      toast.error('되돌리지 못했습니다')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Collapsible className="rounded-md border">
      <CollapsibleTrigger className="group flex h-11 w-full items-center gap-1.5 px-3 text-sm font-medium sm:h-10">
        <ChevronRight
          className="size-4 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        />
        처리 완료 {acked.length}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="divide-y border-t text-sm">
          {acked.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3">
              <span className="min-w-0 flex-1 basis-60 space-y-0.5">
                <span className="block break-words">
                  {a.channel} · <span className="tabular-nums">{a.orderRef}</span>
                  {a.productName ? ` · ${a.productName}` : ''}
                </span>
                <span className="block text-xs break-words text-muted-foreground">
                  {REASON_LABEL[a.reason] ?? a.reason} · {md(a.createdAt)} 처리
                  {a.memo ? ` · ${a.memo}` : ''}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                className="h-11 sm:h-8"
                disabled={busyId === a.id}
                onClick={() => revert(a.id)}
              >
                {busyId === a.id && <Loader2 className="animate-spin" />}
                되돌리기
              </Button>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function ChannelOrderTodo({
  view,
  group,
  channel,
}: {
  view: TodoView
  group: string | null
  channel: string | null
}) {
  const router = useRouter()
  const [target, setTarget] = useState<{ row: RowView; groupId: string } | null>(null)
  const activeGroup = group && group in GROUP_SHORT ? group : null
  const activeChannel = channel && view.channels.some((c) => c.id === channel) ? channel : null
  const href = (g: string | null, c: string | null) => {
    const q = new URLSearchParams()
    if (g) q.set('group', g)
    if (c) q.set('channel', c)
    return q.size ? `${PAGE}?${q}` : PAGE
  }
  const total = Object.values(view.counts).reduce((a, b) => a + b, 0)
  const shown = view.groups.reduce((n, g) => n + g.items.length, 0)
  const chip = (active: boolean) =>
    cn(
      'inline-flex h-8 items-center gap-1 rounded-full border px-3 text-xs',
      active ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted'
    )

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">채널 주문 대조</h1>
          <p className="text-sm text-muted-foreground">
            판매채널 주문과 워크덱 배송 등록을 비교해 확인이 필요한 주문만 모았습니다.
          </p>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">기준: 지금 {hm(view.now)}</p>
      </div>

      {!view.hasChannels ? (
        <div className="rounded-md border p-6 text-center text-sm">
          <p>주문 관측을 켠 판매채널이 없습니다.</p>
          <p className="mt-1 text-muted-foreground">관측은 워크덱 운영자가 채널별로 켭니다.</p>
          <Button asChild variant="outline" className="mt-3 h-11 sm:h-9">
            <Link href={SELLER_HUB_SHIPPING_REGISTRATION_PATH}>배송 등록으로</Link>
          </Button>
        </div>
      ) : (
        <>
          {/* 데스크톱 필터 칩 */}
          <div className="hidden flex-wrap items-center gap-2 sm:flex">
            <Link href={href(null, activeChannel)} className={chip(!activeGroup)}>
              전체
            </Link>
            {Object.entries(GROUP_SHORT).map(([id, label]) => (
              <Link key={id} href={href(id, activeChannel)} className={chip(activeGroup === id)}>
                {label}{' '}
                <span className="tabular-nums">{view.counts[id as keyof typeof view.counts]}</span>
              </Link>
            ))}
          </div>
          {/* 모바일 필터 — Select 2개 */}
          <div className="grid grid-cols-2 gap-2 sm:hidden">
            <Select
              value={activeGroup ?? 'all'}
              onValueChange={(v) => router.push(href(v === 'all' ? null : v, activeChannel))}
            >
              <SelectTrigger className="h-11 w-full" aria-label="묶음">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">묶음: 전체</SelectItem>
                {Object.entries(GROUP_SHORT).map(([id, label]) => (
                  <SelectItem key={id} value={id}>
                    {label} {view.counts[id as keyof typeof view.counts]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={activeChannel ?? 'all'}
              onValueChange={(v) => router.push(href(activeGroup, v === 'all' ? null : v))}
            >
              <SelectTrigger className="h-11 w-full" aria-label="채널">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">채널: 전체</SelectItem>
                {view.channels.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {view.channels.length > 1 && (
            <div className="hidden items-center gap-2 text-xs sm:flex">
              <span className="text-muted-foreground">채널</span>
              <Link href={href(activeGroup, null)} className={chip(!activeChannel)}>
                전체
              </Link>
              {view.channels.map((c) => (
                <Link
                  key={c.id}
                  href={href(activeGroup, c.id)}
                  className={chip(activeChannel === c.id)}
                >
                  {c.name}
                </Link>
              ))}
            </div>
          )}

          {view.notes.map((n) => (
            <p
              key={`${n.channelId}-${n.kind}`}
              className={cn(
                'flex items-start gap-1.5 text-sm',
                n.kind === 'diagnose'
                  ? 'text-muted-foreground'
                  : 'text-amber-700 dark:text-amber-400'
              )}
            >
              {n.kind === 'diagnose' ? (
                <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              ) : (
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              <span>
                {n.channel} — {n.text}
              </span>
            </p>
          ))}

          {shown === 0 && (
            <div className="rounded-md border p-6 text-center text-sm">
              {total === 0 ? (
                <p>지금 확인할 주문이 없습니다.</p>
              ) : (
                <>
                  <p>이 조건에 맞는 주문이 없습니다.</p>
                  <Button asChild variant="outline" className="mt-3 h-11 sm:h-9">
                    <Link href={PAGE}>필터 해제</Link>
                  </Button>
                </>
              )}
            </div>
          )}

          {view.groups
            .filter((g) => g.items.length > 0)
            .map((g) => {
              const link = GROUP_LINK[g.id]
              return (
                <section key={g.id} className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">
                      {g.title} <span className="tabular-nums">{g.items.length}</span>
                    </h2>
                    {link && (
                      <Button asChild variant="ghost" size="sm" className="h-11 sm:h-8">
                        <Link href={link.href}>
                          {link.label} <ArrowRight aria-hidden />
                        </Link>
                      </Button>
                    )}
                  </div>
                  <ItemsTable
                    rows={g.items}
                    groupId={g.id}
                    now={view.now}
                    onAck={(row, groupId) => setTarget({ row, groupId })}
                  />
                  <ItemsList
                    rows={g.items}
                    groupId={g.id}
                    now={view.now}
                    onAck={(row, groupId) => setTarget({ row, groupId })}
                  />
                </section>
              )
            })}

          <AckedSection acked={view.acked} />
        </>
      )}
      <AckDialog
        key={target ? `${target.groupId}|${target.row.fullKey}` : 'closed'}
        target={target}
        onClose={() => setTarget(null)}
      />
    </div>
  )
}
