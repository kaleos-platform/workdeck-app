'use client'

import { useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { FloatingActionBar, floatingActionButtonClass } from '@/components/ui/floating-action-bar'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  NEGATIVE_KEYWORD_RULES as R,
  type CampaignNegativeKeywords,
} from '@/lib/coupang-ads/negative-keyword-rules'
import { BreakevenDialog } from './breakeven-dialog'
import { TermDictionaryDialog, TermSuggestDialog } from './term-dictionary-dialog'

const won = (n: number) => `${n.toLocaleString('ko-KR')}원`

type TabKey = 'candidates' | 'marginLoss' | 'review'

interface Col<T> {
  head: string
  cell: (row: T) => ReactNode
  className?: string
}

/** 선택 가능한 표 — md 미만에서는 지표 열을 숨기고 검색어 아래 한 줄(mobile)로 보인다 */
function SelectTable<T extends { keyword: string }>({
  label,
  rows,
  cols,
  mobile,
  sub,
  action,
  selected,
  onToggle,
}: {
  label: string
  rows: T[]
  cols: Col<T>[]
  mobile: (row: T) => ReactNode
  sub?: (row: T) => ReactNode
  action?: (row: T) => ReactNode
  selected: string[]
  onToggle: (keywords: string[], checked: boolean) => void
}) {
  const lastIndex = useRef<number | null>(null)
  /** shift+클릭 = 직전 클릭 행부터 범위를 클릭한 행의 새 상태로 맞춘다 */
  const toggleRow = (index: number, shiftKey: boolean) => {
    const checked = !selected.includes(rows[index].keyword)
    // 선택이 비었으면(해제·제거·다른 카드 선택 후) 직전 기준 행은 무효 — 행이 빠져 index 가 어긋난다
    const anchor =
      shiftKey &&
      selected.length > 0 &&
      lastIndex.current !== null &&
      lastIndex.current < rows.length
        ? lastIndex.current
        : index
    const from = Math.min(anchor, index)
    const to = Math.max(anchor, index)
    onToggle(
      rows.slice(from, to + 1).map((r) => r.keyword),
      checked
    )
    lastIndex.current = index
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-8">
            <Checkbox
              aria-label={`${label} 전체 선택`}
              checked={rows.length > 0 && selected.length === rows.length}
              onCheckedChange={(v) =>
                onToggle(
                  rows.map((r) => r.keyword),
                  v === true
                )
              }
            />
          </TableHead>
          <TableHead>검색어</TableHead>
          {cols.map((c) => (
            <TableHead key={c.head} className={`hidden md:table-cell ${c.className ?? ''}`}>
              {c.head}
            </TableHead>
          ))}
          {action && <TableHead className="w-0" />}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={r.keyword}>
            <TableCell>
              <Checkbox
                aria-label={`${r.keyword} 선택`}
                checked={selected.includes(r.keyword)}
                onClick={(e) => toggleRow(i, e.shiftKey)}
                onCheckedChange={() => {}}
              />
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{r.keyword}</span>
                {sub?.(r)}
              </div>
              <div className="text-xs break-keep whitespace-normal text-muted-foreground md:hidden">
                {mobile(r)}
              </div>
            </TableCell>
            {cols.map((c) => (
              <TableCell
                key={c.head}
                className={`hidden tabular-nums md:table-cell ${c.className ?? ''}`}
              >
                {c.cell(r)}
              </TableCell>
            ))}
            {action && <TableCell className="text-right whitespace-nowrap">{action(r)}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

const num = 'text-right'

export function CampaignCard({
  c,
  selected,
  busy,
  onToggle,
  onClearSelection,
  onDismiss,
  onRemoveCopy,
  onRelevant,
  onReload,
}: {
  c: CampaignNegativeKeywords
  /** 이 카드에서 선택된 검색어(다른 카드가 선택 중이면 빈 배열) */
  selected: string[]
  busy: boolean
  onToggle: (keywords: string[], checked: boolean) => void
  onClearSelection: () => void
  onDismiss: (keywords: string[]) => void
  /** 클립보드 복사 → 제거 기록. 성공 여부를 돌려준다 */
  onRemoveCopy: (keywords: string[]) => Promise<boolean>
  onRelevant: (keywords: string[]) => void
  onReload: () => void
}) {
  const candidateRows = [
    ...c.candidates.map((k) => ({ ...k, matchedTerm: undefined as string | undefined })),
    ...c.termCandidates,
  ]
  // 처음 열리는 탭 = 항목이 있는 첫 탭(없으면 제외 후보)
  const [tab, setTab] = useState<TabKey>(
    candidateRows.length > 0
      ? 'candidates'
      : c.marginLoss.length > 0
        ? 'marginLoss'
        : c.review.length > 0
          ? 'review'
          : 'candidates'
  )
  const [termOpen, setTermOpen] = useState(false)
  const [breakevenOpen, setBreakevenOpen] = useState(false)
  const [suggest, setSuggest] = useState<string[] | null>(null)

  const marginRevenue = c.marginLoss
    .filter((k) => selected.includes(k.keyword))
    .reduce((s, k) => s + k.revenue, 0)
  const selectedCore = c.marginLoss.filter((k) => k.core && selected.includes(k.keyword)).length

  const barButton = (label: string, onClick: () => void) => (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className={floatingActionButtonClass}
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </Button>
  )

  return (
    <Card data-testid={`campaign-${c.campaignId}`}>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <CardTitle className="text-base">{c.campaignName}</CardTitle>
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => setBreakevenOpen(true)}>
              {c.breakevenRoas !== null
                ? `손익분기 ROAS ${c.breakevenRoas}% · 설정`
                : '손익분기 ROAS 설정'}
            </Button>
            <Button variant="outline" size="sm" onClick={() => setTermOpen(true)}>
              제외 단어 {c.terms.length}개
            </Button>
          </div>
        </div>
        <span className="text-xs text-muted-foreground">
          워크덱에서 제거한 키워드 {c.removedCount}개
        </span>
      </CardHeader>
      <CardContent>
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v as TabKey)
            onClearSelection()
          }}
        >
          <TabsList className="w-full justify-start overflow-x-auto sm:w-fit">
            <TabsTrigger value="candidates" className="shrink-0 px-3">
              제외 후보 ({candidateRows.length})
            </TabsTrigger>
            <TabsTrigger value="marginLoss" className="shrink-0 px-3">
              마진 손실 ({c.marginLoss.length})
            </TabsTrigger>
            <TabsTrigger value="review" className="shrink-0 px-3">
              관련성 검토 ({c.review.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="candidates" className="space-y-3">
            <p className="text-xs text-muted-foreground">
              30일 광고비 {won(c.minAdCost)} 이상{c.breakevenRoas !== null && '(손익분기 CPA)'} ·
              클릭 {R.MIN_CLICKS}회 이상 · 주문 0 · {R.PROTECT_DAYS}일 주문 없음
            </p>
            {candidateRows.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">제외 후보가 없습니다</p>
            ) : (
              <>
                <SelectTable
                  label={c.campaignName}
                  rows={candidateRows}
                  selected={selected}
                  onToggle={onToggle}
                  sub={(k) =>
                    k.matchedTerm && <Badge variant="outline">사전: {k.matchedTerm}</Badge>
                  }
                  mobile={(k) =>
                    `${won(k.adCost30)} · 클릭 ${k.clicks30} · 주문 ${k.orders30} · ${k.lastSpendDate ?? '-'}`
                  }
                  cols={[
                    { head: '30일 광고비', cell: (k) => won(k.adCost30), className: num },
                    { head: '클릭', cell: (k) => k.clicks30, className: num },
                    { head: '14일 주문', cell: (k) => k.orders30, className: num },
                    { head: '마지막 지출일', cell: (k) => k.lastSpendDate ?? '-' },
                  ]}
                />
              </>
            )}
            <ProtectedList c={c} />
          </TabsContent>

          <TabsContent value="marginLoss" className="space-y-3">
            {c.breakevenRoas === null ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-3 text-sm">
                <span className="text-muted-foreground">
                  손익분기 ROAS를 설정하면 주문이 있어도 팔수록 손해인 검색어를 찾아 드려요.
                </span>
                <Button variant="outline" size="sm" onClick={() => setBreakevenOpen(true)}>
                  손익분기 ROAS 설정
                </Button>
              </div>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  최근 {R.MARGIN_SKIP_RECENT_DAYS}일 제외한 {R.MARGIN_WINDOW_DAYS}일 · 클릭{' '}
                  {R.MARGIN_MIN_CLICKS}회 이상 · 손익분기 {c.breakevenRoas}%의{' '}
                  {Math.round(R.MARGIN_ROAS_RATIO * 100)}% 미만 · 손실 큰 순
                </p>
                {c.marginLoss.length === 0 ? (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    마진 손실 검색어가 없습니다
                  </p>
                ) : (
                  <>
                    <SelectTable
                      label={`${c.campaignName} 마진 손실`}
                      rows={c.marginLoss}
                      selected={selected}
                      onToggle={onToggle}
                      sub={(k) => (
                        <>
                          {k.core && (
                            <Badge
                              variant="outline"
                              title={`이 캠페인 광고비의 ${Math.round(k.adShare * 100)}%를 쓰는 주력 검색어 — 제외보다 입찰·목표 ROAS 조정을 먼저 검토하세요`}
                            >
                              주력 검색어 · {Math.round(k.adShare * 100)}%
                            </Badge>
                          )}
                          {k.recovered && <Badge variant="secondary">회복</Badge>}
                        </>
                      )}
                      mobile={(k) =>
                        `손실 ${won(k.estimatedLoss)} · ROAS ${k.roas}% · ${won(k.adCost)} · 클릭 ${k.clicks} · 주문 ${k.orders} · 최근 30일 ${k.roas30 === null ? '-' : `${k.roas30}%`}`
                      }
                      cols={[
                        { head: '90일 광고비', cell: (k) => won(k.adCost), className: num },
                        { head: '클릭', cell: (k) => k.clicks, className: num },
                        { head: '주문', cell: (k) => k.orders, className: num },
                        { head: '90일 ROAS', cell: (k) => `${k.roas}%`, className: num },
                        {
                          head: '추정 손실',
                          cell: (k) => (
                            <span className="font-semibold">{won(k.estimatedLoss)}</span>
                          ),
                          className: num,
                        },
                        {
                          head: '최근 30일 ROAS',
                          cell: (k) => (k.roas30 === null ? '-' : `${k.roas30}%`),
                          className: num,
                        },
                      ]}
                    />
                    {selected.length > 0 && (
                      <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
                        <AlertTriangle />
                        <AlertDescription className="text-amber-800 dark:text-amber-300">
                          주문이 있는 검색어예요. 제외하면 이 매출({won(marginRevenue)})도 함께
                          사라져요
                          {selectedCore > 0 &&
                            ` · 주력 검색어 ${selectedCore}개가 포함됐어요. 제외보다 입찰·목표 ROAS 조정을 먼저 검토하세요`}
                        </AlertDescription>
                      </Alert>
                    )}
                  </>
                )}
              </>
            )}
          </TabsContent>

          <TabsContent value="review" className="space-y-3">
            <p className="text-xs text-muted-foreground">
              30일 광고비 {won(R.REVIEW_MIN_AD_COST)} 이상 · 주문 0 · 미검토 · 광고비 큰 순
            </p>
            {c.review.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                검토할 검색어가 없습니다
              </p>
            ) : (
              <>
                <SelectTable
                  label={`${c.campaignName} 관련성 검토`}
                  rows={c.review}
                  selected={selected}
                  onToggle={onToggle}
                  mobile={(k) => `${won(k.adCost30)} · 클릭 ${k.clicks30}`}
                  cols={[
                    { head: '30일 광고비', cell: (k) => won(k.adCost30), className: num },
                    { head: '클릭', cell: (k) => k.clicks30, className: num },
                  ]}
                  action={(k) => (
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        aria-label={`${k.keyword} 상품과 안 맞음`}
                        onClick={() => handleMismatch([k.keyword])}
                      >
                        상품과 안 맞음
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={`${k.keyword} 관련 있음`}
                        onClick={() => onRelevant([k.keyword])}
                      >
                        관련 있음
                      </Button>
                    </div>
                  )}
                />
              </>
            )}
          </TabsContent>
        </Tabs>
      </CardContent>

      <FloatingActionBar
        open={selected.length > 0}
        onClear={onClearSelection}
        clearDisabled={busy}
        actions={
          tab === 'review' ? (
            <>
              {barButton('관련 있음', () => onRelevant(selected))}
              {barButton('상품과 안 맞음', () => handleMismatch(selected))}
            </>
          ) : (
            <>
              {barButton('제외 안 함', () => onDismiss(selected))}
              {barButton('제거 후 복사', () => onRemoveCopy(selected))}
            </>
          )
        }
      >
        <span className="text-sm font-semibold">{selected.length}개 선택됨</span>
        {tab === 'marginLoss' && (
          <span className="text-xs text-background/70">
            매출 {won(marginRevenue)} 함께 사라짐
            {selectedCore > 0 && ` · 주력 검색어 ${selectedCore}개 — 입찰·목표 ROAS 조정 먼저`}
          </span>
        )}
      </FloatingActionBar>
      <TermDictionaryDialog
        campaignId={c.campaignId}
        campaignName={c.campaignName}
        open={termOpen}
        onOpenChange={setTermOpen}
        onChanged={onReload}
      />
      <BreakevenDialog
        campaignId={c.campaignId}
        campaignName={c.campaignName}
        open={breakevenOpen}
        onOpenChange={setBreakevenOpen}
        onSaved={onReload}
      />
      {suggest && (
        <TermSuggestDialog
          campaignId={c.campaignId}
          keywords={suggest}
          existingTerms={c.terms.map((t) => t.term)}
          onClose={() => setSuggest(null)}
          onChanged={onReload}
        />
      )}
    </Card>
  )

  /** 「상품과 안 맞음」 = 제거 후 복사 흐름 재사용, 성공하면 사전 추가 제안 */
  async function handleMismatch(keywords: string[]) {
    if (await onRemoveCopy(keywords)) setSuggest(keywords)
  }
}

/** 90일 주문이 있어 제외 대상이 아닌 키워드 — 선택 불가, 이유만 표시 */
function ProtectedList({ c }: { c: CampaignNegativeKeywords }) {
  if (c.protected.length === 0) return null
  return (
    <details className="group rounded-md border px-3 py-2 text-sm">
      <summary className="flex cursor-pointer items-center gap-1 text-muted-foreground">
        <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
        90일 주문 있어 제외 {c.protected.length}개
      </summary>
      <ul className="mt-2 space-y-1 text-xs">
        {c.protected.map((p) => (
          <li key={p.keyword}>
            <b>{p.keyword}</b>
            {p.matchedTerm && ` · 사전: ${p.matchedTerm}`} · 90일 주문 {p.orders90}건 · 매출{' '}
            {won(p.revenue90)} · ROAS {p.roas90 === null ? '-' : `${p.roas90}%`}
          </li>
        ))}
      </ul>
    </details>
  )
}
