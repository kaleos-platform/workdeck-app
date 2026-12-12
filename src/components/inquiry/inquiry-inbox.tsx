'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { AlertTriangle, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { InquiryCustomerBadge, type InquiryCustomerVia } from './inquiry-customer-badge'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
import {
  INQUIRY_SETTINGS_PATH,
  SETTINGS_INTEGRATIONS_PATH,
  getInquiryConversationPath,
} from '@/lib/deck-routes'
import {
  INQUIRY_STATUS_TABS,
  InquiryStatusBadge,
  SPAM_REASON_LABELS,
  formatInquiryDateTime,
  type InquiryStatus,
} from './inquiry-status'

type Row = {
  customerVia?: InquiryCustomerVia
  id: string
  status: InquiryStatus
  category: string | null
  spamReason: string | null
  createdAt: string
  brand: { id: string; name: string } | null
  summary: string | null
  preview: string | null
  name: string | null
  company: string | null
  triageState?: 'PENDING' | 'DONE' | 'FAILED'
  draftExpired?: boolean
}

type SettingsInfo = {
  aiEnabled: boolean
  slackInstalled: boolean
  inquiryChannel: { channelId: string } | null
  approvalsChannel: { channelId: string } | null
  categories?: { key: string; label: string }[]
}

type ListResponse = {
  conversations: Row[]
  total: number
  page: number
  pageSize: number
  counts: Partial<Record<InquiryStatus, number>>
  categories: string[]
}

const ALL = '__all__'
const NONE = '__none__'
const PAGE_SIZE = 30

export function InquiryInbox() {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const statusParam = params.get('status')
  const status: InquiryStatus =
    INQUIRY_STATUS_TABS.find((t) => t.value === statusParam)?.value ?? 'NEEDS_REPLY'
  const brandId = params.get('brandId') ?? ALL
  const category = params.get('category') ?? ALL
  const q = params.get('q') ?? ''
  const page = Math.max(1, Number(params.get('page')) || 1)

  const [search, setSearch] = useState(q)
  const [result, setResult] = useState<{ key: string; data: ListResponse | null } | null>(null)
  const [brands, setBrands] = useState<{ id: string; name: string }[]>([])
  const [info, setInfo] = useState<SettingsInfo | null>(null)

  const setParam = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(params.toString())
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === ALL || v === '') next.delete(k)
        else next.set(k, v)
      }
      if (!('page' in patch)) next.delete('page')
      const qs = next.toString()
      router.replace(qs ? `${pathname}?${qs}` : pathname)
    },
    [params, pathname, router]
  )

  // 검색어는 입력이 멈춘 뒤 URL 에 반영한다
  useEffect(() => {
    if (search.trim() === q) return
    const t = setTimeout(() => setParam({ q: search.trim() }), 300)
    return () => clearTimeout(t)
  }, [search, q, setParam])

  useEffect(() => {
    fetch('/api/d/inquiry/brands')
      .then((r) => (r.ok ? r.json() : { brands: [] }))
      .then((d: { brands: { id: string; name: string }[] }) => setBrands(d.brands))
      .catch(() => setBrands([]))
  }, [])

  useEffect(() => {
    fetch('/api/d/inquiry/settings')
      .then((r) => (r.ok ? (r.json() as Promise<SettingsInfo>) : null))
      .then(setInfo)
      .catch(() => setInfo(null))
  }, [])

  const query = new URLSearchParams({ status, page: String(page), pageSize: String(PAGE_SIZE) })
  if (brandId !== ALL) query.set('brandId', brandId)
  if (category !== ALL) query.set('category', category)
  if (q) query.set('q', q)
  const queryString = query.toString()
  // 분류는 key 로 저장된다 — 표시는 설정의 이름으로(비활성 분류도 이름 유지)
  const categoryLabel = (key: string) => info?.categories?.find((c) => c.key === key)?.label ?? key

  useEffect(() => {
    let alive = true
    fetch(`/api/d/inquiry/conversations?${queryString}`)
      .then((r) => (r.ok ? (r.json() as Promise<ListResponse>) : Promise.reject(new Error())))
      .then((d) => alive && setResult({ key: queryString, data: d }))
      .catch(() => alive && setResult({ key: queryString, data: null }))
    return () => {
      alive = false
    }
  }, [queryString])

  const data = result?.data ?? null
  const loading = result?.key !== queryString
  const error = !loading && !data

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1
  const isSpamTab = status === 'SPAM_SUSPECTED'

  const summaryText = (row: Row) =>
    isSpamTab
      ? (SPAM_REASON_LABELS[row.spamReason ?? ''] ?? row.spamReason ?? '-')
      : (row.summary ?? row.preview?.slice(0, 80) ?? '-')
  const emptyText =
    q || brandId !== ALL || category !== ALL
      ? '조건에 맞는 문의가 없습니다.'
      : '이 상태의 문의가 없습니다.'
  const rowBadges = (row: Row) => (
    <>
      <InquiryStatusBadge status={row.status} />
      <InquiryCustomerBadge via={row.customerVia} />
      {row.triageState === 'FAILED' && (
        <Badge
          variant="outline"
          className="border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400"
        >
          분석 실패
        </Badge>
      )}
      {row.draftExpired && <Badge variant="secondary">초안 만료</Badge>}
    </>
  )

  const slackProblem = info
    ? !info.slackInstalled
      ? 'Slack이 연결되어 있지 않아 새 문의 알림이 오지 않습니다.'
      : !info.inquiryChannel && !info.approvalsChannel
        ? 'Slack 알림 채널이 정해지지 않아 새 문의 알림이 오지 않습니다.'
        : null
    : null

  return (
    <div className="space-y-3">
      {slackProblem && (
        <Alert>
          <AlertTriangle aria-hidden />
          <AlertDescription>
            <span>
              {slackProblem}{' '}
              <Link href={INQUIRY_SETTINGS_PATH} className="underline underline-offset-2">
                응대 설정
              </Link>
              {!info?.slackInstalled && (
                <>
                  {' · '}
                  <Link href={SETTINGS_INTEGRATIONS_PATH} className="underline underline-offset-2">
                    Slack 연결하기
                  </Link>
                </>
              )}
            </span>
          </AlertDescription>
        </Alert>
      )}
      {info && !info.aiEnabled && (
        <p className="text-sm text-muted-foreground">
          AI 사용이 꺼져 있어 답장 초안은 직접 작성합니다.
        </p>
      )}
      <Select value={status} onValueChange={(v) => setParam({ status: v })}>
        <SelectTrigger className="w-full sm:hidden" aria-label="상태 필터">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {INQUIRY_STATUS_TABS.map((t) => (
            <SelectItem key={t.value} value={t.value}>
              {t.label} ({data?.counts[t.value] ?? 0})
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Tabs
        value={status}
        onValueChange={(v) => setParam({ status: v })}
        className="hidden sm:flex"
      >
        <TabsList className="w-full max-w-full justify-start overflow-x-auto">
          {INQUIRY_STATUS_TABS.map((t) => (
            <TabsTrigger key={t.value} value={t.value} className="flex-none gap-1.5">
              {t.label}
              <span className="text-xs text-muted-foreground tabular-nums">
                {data?.counts[t.value] ?? 0}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <Select value={brandId} onValueChange={(v) => setParam({ brandId: v })}>
          <SelectTrigger className="w-full sm:w-40" aria-label="브랜드 필터">
            <SelectValue placeholder="브랜드" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>모든 브랜드</SelectItem>
            {brands.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={category} onValueChange={(v) => setParam({ category: v })}>
          <SelectTrigger className="w-full sm:w-40" aria-label="분류 필터">
            <SelectValue placeholder="분류" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>모든 분류</SelectItem>
            <SelectItem value={NONE}>미분류</SelectItem>
            {(data?.categories ?? []).map((c) => (
              <SelectItem key={c} value={c}>
                {categoryLabel(c)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative col-span-2 w-full sm:w-64">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="본문·회사 검색"
            aria-label="문의 검색"
            className="pl-8"
          />
        </div>
      </div>

      <section className="sm:hidden" aria-label="모바일 문의 목록">
        {error ? (
          <p className="rounded-md border py-10 text-center text-sm text-muted-foreground">
            문의를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
          </p>
        ) : loading && !data ? (
          <p className="rounded-md border py-10 text-center text-sm text-muted-foreground">
            불러오는 중…
          </p>
        ) : data && data.conversations.length === 0 ? (
          <p className="rounded-md border py-10 text-center text-sm text-muted-foreground">
            {emptyText}
          </p>
        ) : (
          <ul className={cn('divide-y rounded-md border', loading && 'opacity-60')}>
            {data?.conversations.map((row) => (
              <li key={row.id}>
                <Link
                  href={getInquiryConversationPath(row.id)}
                  className="block space-y-1 px-3 py-2.5 hover:bg-muted/50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">
                      {row.name ?? '-'}
                      {row.company && (
                        <span className="font-normal text-muted-foreground"> · {row.company}</span>
                      )}
                    </span>
                    <span className="flex shrink-0 flex-wrap justify-end gap-1">
                      {rowBadges(row)}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-sm">{summaryText(row)}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatInquiryDateTime(row.createdAt)} · {row.brand?.name ?? '-'} ·{' '}
                    {row.category ? categoryLabel(row.category) : '미분류'}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="hidden rounded-md border sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-28">접수</TableHead>
              <TableHead className="w-32">브랜드</TableHead>
              <TableHead className="w-28">분류</TableHead>
              <TableHead className="w-44">이름 · 회사</TableHead>
              <TableHead>{isSpamTab ? '걸린 이유' : '요약'}</TableHead>
              <TableHead className="w-40">상태</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {error ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  문의를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.
                </TableCell>
              </TableRow>
            ) : loading && !data ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  불러오는 중…
                </TableCell>
              </TableRow>
            ) : data && data.conversations.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  {emptyText}
                </TableCell>
              </TableRow>
            ) : (
              data?.conversations.map((row) => (
                <TableRow
                  key={row.id}
                  className={cn('cursor-pointer hover:bg-muted/50', loading && 'opacity-60')}
                  onClick={(e) => {
                    // 링크 클릭은 Link 가 이동한다 — 행 onClick 과 이중 이동 방지
                    if ((e.target as HTMLElement).closest('a')) return
                    router.push(getInquiryConversationPath(row.id))
                  }}
                >
                  <TableCell className="text-xs whitespace-nowrap tabular-nums">
                    <Link
                      href={getInquiryConversationPath(row.id)}
                      className="underline-offset-2 hover:underline"
                    >
                      {formatInquiryDateTime(row.createdAt)}
                    </Link>
                  </TableCell>
                  <TableCell className="truncate">{row.brand?.name ?? '-'}</TableCell>
                  <TableCell className="truncate text-muted-foreground">
                    {row.category ? categoryLabel(row.category) : '미분류'}
                  </TableCell>
                  <TableCell className="truncate">
                    {row.name ?? '-'}
                    {row.company && <span className="text-muted-foreground"> · {row.company}</span>}
                  </TableCell>
                  <TableCell className="max-w-0">
                    <Link
                      href={getInquiryConversationPath(row.id)}
                      className="block truncate hover:underline"
                    >
                      {summaryText(row)}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">{rowBadges(row)}</div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {data && totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <span className="text-muted-foreground tabular-nums">
            {page} / {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setParam({ page: String(page - 1) })}
          >
            이전
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => setParam({ page: String(page + 1) })}
          >
            다음
          </Button>
        </div>
      )}
    </div>
  )
}
