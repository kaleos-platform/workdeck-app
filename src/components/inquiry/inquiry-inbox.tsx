'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { Search } from 'lucide-react'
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
import { getInquiryConversationPath } from '@/lib/deck-routes'
import {
  INQUIRY_STATUS_TABS,
  InquiryStatusBadge,
  SPAM_REASON_LABELS,
  formatInquiryDateTime,
  type InquiryStatus,
} from './inquiry-status'

type Row = {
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

  const query = new URLSearchParams({ status, page: String(page), pageSize: String(PAGE_SIZE) })
  if (brandId !== ALL) query.set('brandId', brandId)
  if (category !== ALL) query.set('category', category)
  if (q) query.set('q', q)
  const queryString = query.toString()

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

  return (
    <div className="space-y-3">
      <Tabs value={status} onValueChange={(v) => setParam({ status: v })}>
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

      <div className="flex flex-wrap items-center gap-2">
        <Select value={brandId} onValueChange={(v) => setParam({ brandId: v })}>
          <SelectTrigger className="w-40" aria-label="브랜드 필터">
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
          <SelectTrigger className="w-40" aria-label="분류 필터">
            <SelectValue placeholder="분류" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>모든 분류</SelectItem>
            <SelectItem value={NONE}>미분류</SelectItem>
            {(data?.categories ?? []).map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative w-full sm:w-64">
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

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-28">접수</TableHead>
              <TableHead className="w-32">브랜드</TableHead>
              <TableHead className="w-28">분류</TableHead>
              <TableHead className="w-44">이름 · 회사</TableHead>
              <TableHead>{isSpamTab ? '걸린 이유' : '요약'}</TableHead>
              <TableHead className="w-28">상태</TableHead>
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
                  {q || brandId !== ALL || category !== ALL
                    ? '조건에 맞는 문의가 없습니다.'
                    : '이 상태의 문의가 없습니다.'}
                </TableCell>
              </TableRow>
            ) : (
              data?.conversations.map((row) => (
                <TableRow key={row.id} className={loading ? 'opacity-60' : undefined}>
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
                    {row.category ?? '미분류'}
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
                      {isSpamTab
                        ? (SPAM_REASON_LABELS[row.spamReason ?? ''] ?? row.spamReason ?? '-')
                        : (row.summary ?? row.preview?.slice(0, 80) ?? '-')}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <InquiryStatusBadge status={row.status} />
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
