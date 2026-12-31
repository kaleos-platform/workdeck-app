'use client'

import { useState } from 'react'
import { AlertTriangle, Plus, Search } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import type { Brand, KnowledgeItem, Visibility } from './inquiry-knowledge'

const ALL = '__all__'
const COMMON = '__common__'

export const VISIBILITY_LABEL: Record<Visibility, string> = {
  PUBLIC: '공개 FAQ',
  INTERNAL: '내부 지식',
}

function VisibilityBadge({ v }: { v: Visibility }) {
  return <Badge variant={v === 'PUBLIC' ? 'default' : 'secondary'}>{VISIBILITY_LABEL[v]}</Badge>
}

const firstLine = (s: string) => s.split('\n').find((l) => l.trim()) ?? ''
const usedAt = (iso: string | null) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${d.getMonth() + 1}/${d.getDate()}`
}
const countText = (i: KnowledgeItem) => (i.visibility === 'PUBLIC' ? String(i.useCount) : '—')

export function InquiryKnowledgeItems({
  items,
  brands,
  nearLimit,
  onEdit,
  onNew,
  onShowGaps,
}: {
  items: KnowledgeItem[]
  brands: Brand[]
  nearLimit: { brandId: string | null; length: number }[]
  onEdit: (item: KnowledgeItem) => void
  onNew: () => void
  onShowGaps: () => void
}) {
  const [brandFilter, setBrandFilter] = useState(ALL)
  const [visFilter, setVisFilter] = useState(ALL)
  const [q, setQ] = useState('')

  const brandName = (id: string | null) =>
    id === null ? '공통' : (brands.find((b) => b.id === id)?.name ?? '-')

  if (items.length === 0) {
    return (
      <div className="space-y-3 rounded-md border px-4 py-10 text-center">
        <p className="font-medium">아직 응대 지식이 없습니다</p>
        <p className="text-sm text-muted-foreground">
          고객 대화창 AI는 여기 공개 FAQ로만 답합니다. 비어 있으면 모든 질문이 바로 접수로
          넘어갑니다.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={onNew}>
            <Plus aria-hidden /> 첫 FAQ 추가
          </Button>
          <Button variant="ghost" onClick={onShowGaps}>
            답 못한 질문 보기
          </Button>
        </div>
      </div>
    )
  }

  const needle = q.trim().toLowerCase()
  const rows = items.filter(
    (i) =>
      (brandFilter === ALL ||
        (brandFilter === COMMON ? i.brandId === null : i.brandId === brandFilter)) &&
      (visFilter === ALL || i.visibility === visFilter) &&
      (!needle || `${i.question}\n${i.answer}`.toLowerCase().includes(needle))
  )
  const warn = nearLimit.map((n) => brandName(n.brandId))

  return (
    <div className="space-y-3">
      {nearLimit.length > 0 && (
        <Alert className="border-amber-300 bg-amber-50 text-amber-900">
          <AlertTriangle aria-hidden />
          <AlertDescription className="text-amber-900">
            {warn.join(', ')} 고객이 보는 공개 FAQ가 상한(10,000자)에 가깝습니다. 오래된 항목을 줄여
            주세요.
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select value={brandFilter} onValueChange={setBrandFilter}>
          <SelectTrigger className="w-40" aria-label="브랜드 필터">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>모든 브랜드</SelectItem>
            <SelectItem value={COMMON}>공통</SelectItem>
            {brands.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={visFilter} onValueChange={setVisFilter}>
          <SelectTrigger className="w-36" aria-label="구분 필터">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>모든 구분</SelectItem>
            <SelectItem value="PUBLIC">공개 FAQ</SelectItem>
            <SelectItem value="INTERNAL">내부 지식</SelectItem>
          </SelectContent>
        </Select>
        <div className="relative min-w-40 flex-1 sm:max-w-xs">
          <Search
            className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="주제·안내 내용 검색"
            aria-label="응대 지식 검색"
            className="pl-8"
          />
        </div>
        <Button onClick={onNew} className="ml-auto">
          <Plus aria-hidden /> 항목 추가
        </Button>
      </div>

      <section className="sm:hidden" aria-label="모바일 항목 목록">
        {rows.length === 0 ? (
          <p className="rounded-md border py-10 text-center text-sm text-muted-foreground">
            조건에 맞는 항목이 없습니다.
          </p>
        ) : (
          <ul className="divide-y rounded-md border">
            {rows.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  onClick={() => onEdit(i)}
                  className="block w-full space-y-1 px-3 py-2.5 text-left hover:bg-muted/50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">{i.question}</span>
                    <VisibilityBadge v={i.visibility} />
                  </div>
                  <p className="line-clamp-1 text-sm text-muted-foreground">
                    {firstLine(i.answer)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {brandName(i.brandId)} · 사용 {countText(i)} · 최근 {usedAt(i.lastUsedAt)}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="hidden rounded-md border sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>주제</TableHead>
              <TableHead className="w-28">구분</TableHead>
              <TableHead className="w-32">브랜드</TableHead>
              <TableHead className="w-16 text-right">사용</TableHead>
              <TableHead className="w-24 text-right">최근 사용</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  조건에 맞는 항목이 없습니다.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((i) => (
                <TableRow
                  key={i.id}
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={() => onEdit(i)}
                >
                  <TableCell className="max-w-0">
                    <button
                      type="button"
                      className="block w-full text-left"
                      onClick={(e) => {
                        e.stopPropagation()
                        onEdit(i)
                      }}
                    >
                      <span className="block truncate font-medium">{i.question}</span>
                      <span className="line-clamp-1 text-muted-foreground">
                        {firstLine(i.answer)}
                      </span>
                    </button>
                  </TableCell>
                  <TableCell>
                    <VisibilityBadge v={i.visibility} />
                  </TableCell>
                  <TableCell className="truncate">{brandName(i.brandId)}</TableCell>
                  <TableCell className="text-right tabular-nums">{countText(i)}</TableCell>
                  <TableCell className="text-right tabular-nums">{usedAt(i.lastUsedAt)}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
