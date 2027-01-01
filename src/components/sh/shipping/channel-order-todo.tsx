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
import { overdueLabel, shortChannelName } from '@/lib/channel-orders/display'
import type { AckView, LineView, RowView, TodoView } from '@/lib/channel-orders/todo-view'

const GROUP_SHORT: Record<string, string> = {
  B: '배송 등록 안 됨',
  X: '교환 재발송',
  R: '반품 확인',
  E: '출고 기한 지남',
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
/** 묶음 제목 아래 설명 — 줄마다 반복하지 않고 묶음당 한 번만 */
const GROUP_DESC: Record<string, string> = {
  B: '채널에는 있는데 워크덱에 배송이 등록되지 않은 주문입니다.',
  X: '교환 배송을 등록하세요. 위킵 출고 주문이면 원 주문 환불은 위킵에 등록하세요.',
  R: '3PL(위킵·N배송) 출고 주문이면 위킵에 환불이 등록됐는지 확인한 뒤 처리 완료를 누르세요.',
  E: '채널 출고 기한이 지났는데 송장이 없는 주문입니다. 워크덱 배송 등록 여부와 상관없이 나옵니다.',
  A: '워크덱에 등록한 수량이나 주문이 채널과 다른 주문입니다.',
  D: '채널에서 취소됐는데 배송 묶음에 남은 주문입니다.',
  OLD: '오래 처리되지 않은 주문입니다. 채널에서 직접 확인하세요.',
}
/** 반품 묶음에 N배송 교환·반품 건이 있을 때만 안내 문장을 붙인다 */
function groupDesc(id: string, items: RowView[]): string | undefined {
  const base = GROUP_DESC[id]
  if (id !== 'R') return base
  const extra = [
    items.some((r) => r.code === 'exchange_3pl') &&
      'N배송 교환 건은 위킵에서 처리하니 처리됐는지 확인하세요.',
    items.some((r) => r.code === 'return_3pl') &&
      'N배송 반품은 위킵에 자동으로 넘어가지 않으니 위킵에 반품 처리를 직접 요청하세요.',
  ].filter(Boolean)
  return [base, ...extra].join(' ')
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
  iso ? `${pad(kst(iso).getUTCMonth() + 1)}-${pad(kst(iso).getUTCDate())}` : ''
const hm = (iso: string) => `${pad(kst(iso).getUTCHours())}:${pad(kst(iso).getUTCMinutes())}`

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
  if (groupId === 'E') out.push(row.dueAt ? overdueLabel(row.dueAt, now) : '출고 기한 지남')
  if (row.overdueAt) out.push(overdueLabel(row.overdueAt, now))
  if (row.code === 'return_3pl') out.push('N배송 반품 · 위킵에 반품 요청 필요')
  if (row.code === 'excel_missing_in_obs' && row.registered != null)
    out.push(`채널에서 이 주문을 찾지 못함 · 워크덱 등록 ${row.registered}개`)
  if (row.code === 'exchange' && row.registered)
    out.push(`교환 ${row.channelQty}개 중 ${row.registered}개만 등록됨`)
  if (row.code === 'qty_lt_excel') out.push(`등록 ${row.registered}개 · 채널 ${row.channelQty}개`)
  return out
}

function ChannelName({ row }: { row: RowView }) {
  return row.adminUrl ? (
    <a
      href={row.adminUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="underline-offset-2 hover:underline"
      title={`${row.channel} 관리자 열기`}
    >
      {shortChannelName(row.channel)}
    </a>
  ) : (
    <span title={row.channel}>{shortChannelName(row.channel)}</span>
  )
}

function ProductText({ line, row }: { line?: LineView; row: RowView }) {
  if (!line && !row.productName)
    return <span className="block text-muted-foreground">채널 주문 없음</span>
  const name = line ? line.productName : row.productName
  const text = line?.optionText ? `${name} · ${line.optionText}` : name
  return (
    <span className="line-clamp-2 break-keep" title={text ?? undefined}>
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
          return (
            <Fragment key={r.fullKey}>
              {lines.map((l, i) => (
                <TableRow key={i} className={cn(i > 0 && 'border-t-0', sub.length && 'border-b-0')}>
                  <TableCell className="break-keep whitespace-normal">
                    {i === 0 && <ChannelName row={r} />}
                  </TableCell>
                  <TableCell className="truncate tabular-nums" title={r.ref}>
                    {i === 0 && r.ref}
                  </TableCell>
                  <TableCell className="break-keep whitespace-normal">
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
                <TableRow>
                  <TableCell />
                  <TableCell colSpan={8} className="pt-0 text-xs text-red-600 dark:text-red-400">
                    <TriangleAlert className="mr-1 inline size-3" aria-hidden />
                    {sub.join(' · ')}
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
        return (
          <li key={r.fullKey} className="space-y-1.5 p-3 text-sm">
            <p className="font-medium">
              <ChannelName row={r} /> · <span className="tabular-nums">{r.ref}</span>
            </p>
            {(r.lines.length ? r.lines : [undefined]).map((l, i) => (
              <div key={i} className="space-y-0.5">
                <p className="break-words break-keep">
                  {l
                    ? l.optionText
                      ? `${l.productName} · ${l.optionText}`
                      : l.productName
                    : (r.productName ?? '채널 주문 없음')}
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
                <span className="block break-words break-keep">
                  {shortChannelName(a.channel)} · <span className="tabular-nums">{a.orderRef}</span>
                  {a.productName ? ` · ${a.productName}` : ''}
                </span>
                <span className="block text-xs break-words break-keep text-muted-foreground">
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

const HOLD_LABEL: Record<string, string> = {
  unmatched_product: '상품 연결 안 됨',
  claim: '교환·반품·일부 취소',
  cancelled: '취소',
  arrival_guarantee: 'N배송',
  registered_manual: '직접 등록됨',
  dispatched: '이미 출고',
}

function PreviewSection({ preview }: { preview: TodoView['preview'] }) {
  if (!preview.length) return null
  return (
    <Collapsible className="rounded-md border">
      <CollapsibleTrigger className="group flex h-11 w-full items-center gap-1.5 px-3 text-sm font-medium sm:h-10">
        <ChevronRight
          className="size-4 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        />
        자동 등록 미리보기
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-3 border-t p-3 text-sm">
          <p className="break-keep text-muted-foreground">
            최근 7일 결제 후 1영업일이 지난 주문을 자동으로 등록했다면 직접 등록한 내용과 같았을지
            비교합니다. 배송 데이터는 바뀌지 않습니다.
          </p>
          {preview.map((p) => {
            const holds = Object.entries(HOLD_LABEL)
              .map(([k, label]) => {
                const n = p.holds[k as keyof typeof p.holds]
                return n ? `${label} ${n}` : null
              })
              .filter(Boolean)
            return (
              <div key={p.channelId} className="space-y-1">
                <p className="break-keep tabular-nums">
                  <span className="font-medium">{shortChannelName(p.channel)}</span> — 대상{' '}
                  {p.total}건 · 일치 {p.agree} · 주문 단위로 묶어 등록 {p.merged_manual} · 다름{' '}
                  {p.mismatch} · 직접 등록 없음 {p.missing_manual} · 비교 불가 {p.unverified} · 지금
                  자동 등록 가능 {p.ready}
                  {holds.length > 0 && ` · 자동 등록 제외: ${holds.join(', ')}`}
                </p>
                {p.samples.length > 0 && (
                  <ul className="space-y-0.5 text-xs text-muted-foreground">
                    {p.samples.map((x) => (
                      <li key={x.unitKey} className="break-all">
                        <span className="tabular-nums">{x.orderRef}</span> · {x.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </div>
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
  const chip = (active: boolean, count?: number) =>
    cn(
      'inline-flex h-8 items-center gap-1 rounded-full border px-3 text-xs',
      active
        ? 'border-primary bg-primary text-primary-foreground'
        : count === 0
          ? 'border-dashed text-muted-foreground hover:bg-muted'
          : 'font-medium hover:bg-muted'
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
          <PreviewSection preview={view.preview} />

          {/* 데스크톱 필터 칩 */}
          <div className="hidden flex-wrap items-center gap-2 sm:flex">
            <Link href={href(null, activeChannel)} className={chip(!activeGroup)}>
              전체
            </Link>
            {Object.entries(GROUP_SHORT).map(([id, label]) => (
              <Link
                key={id}
                href={href(id, activeChannel)}
                className={chip(activeGroup === id, view.counts[id as keyof typeof view.counts])}
              >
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
                    {shortChannelName(c.name)}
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
                  {shortChannelName(c.name)}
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
                {shortChannelName(n.channel)} — {n.text}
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
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="min-w-0 text-lg font-semibold">
                      {GROUP_SHORT[g.id] ?? g.title}{' '}
                      <span className="tabular-nums">{g.items.length}</span>
                    </h2>
                    {link && (
                      <Button asChild variant="ghost" size="sm" className="h-11 shrink-0 sm:h-8">
                        <Link href={link.href}>
                          {link.label} <ArrowRight aria-hidden />
                        </Link>
                      </Button>
                    )}
                  </div>
                  {groupDesc(g.id, g.items) && (
                    <p className="text-sm break-keep text-muted-foreground">
                      {groupDesc(g.id, g.items)}
                    </p>
                  )}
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
