'use client'

/**
 * 재무 관리 Deck — P5 거래 내역(확인·처리) 뷰
 * 탭 1: 확인·처리(스테이징 DRAFT 행)
 * 탭 2: 전체 거래(확정 FinTransaction)
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import { Plus, Trash2, Sparkles, Tag, X, ArrowUp, ArrowDown, ChevronsUpDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { FloatingActionBar, floatingActionButtonClass } from '@/components/ui/floating-action-bar'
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
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { classStatusBadge, accountKindLabel, formatWon } from '@/components/finance/format'
import { MEMO_MAX } from '@/lib/finance/memo'
import { ymdOf } from '@/lib/finance/aggregate'
import { finTxnLabel } from '@/lib/finance/txn-label'
import { InfoHint } from '@/components/finance/info-hint'
import {
  useRuleNotice,
  ruleNoticeText,
  type RuleNoticeParams,
} from '@/components/finance/use-rule-notice'
import { CategoryCombobox } from '@/components/finance/category-combobox'
import { MobileTransactionCard } from '@/components/finance/mobile-transaction-card'
import { useBelowSm } from '@/hooks/use-below-sm'
import { useShiftSelect } from '@/components/finance/use-shift-select'
import { ImportDeleteDialog } from '@/components/finance/import-delete-dialog'
import { CategoryMultiCombobox } from '@/components/finance/category-multi-combobox'
import { AddCategoryDialog } from '@/components/finance/add-category-dialog'
import {
  buildClassifyOptions,
  buildFilterCategoryOptions,
  comboOptionLabel,
  UNCATEGORIZED_OPTION_ID,
  type ComboOption,
} from '@/lib/finance/category-options'
import type {
  FinAccountKind,
  FinCategoryType,
  FinClassStatus,
  FinStagedResolution,
} from '@/generated/prisma/enums'

// ─── 타입 정의 ───────────────────────────────────────────────────────────────

type CategoryNode = {
  id: string
  parentId: string | null
  name: string
  type: string
  isActive: boolean
  children: CategoryNode[]
}

type StagedRow = {
  memoSaving?: boolean
  id: string
  importId: string
  accountId: string
  txnDate: string
  direction: 'IN' | 'OUT'
  amount: number
  balanceAfter: number | null
  description: string | null
  counterparty: string | null
  approvalNo: string | null
  cancelFlag: string | null
  memo: string | null
  excludeFromAnalysis: boolean
  classStatus: FinClassStatus
  resolution: FinStagedResolution
  matchedRuleId: string | null
  categoryId: string | null
  category: { id: string; name: string; parent: { name: string } | null } | null
  account: { id: string; name: string; kind: FinAccountKind }
  /** 미분류 행의 룰(키워드) 추천 — 서버가 배치 계산. 매칭 없으면 null. 버튼 없이 자동 표시. */
  ruleSuggestion: { categoryId: string; categoryName: string; reason: string } | null
  /** 중복 행의 기존 확정 거래 값 — 저장 시 적요는 덮이고, 분류는 preserve 규칙을 따른다 */
  prev: {
    description: string | null
    counterparty: string | null
    categoryName: string | null
    categoryParentName: string | null
  } | null
}

type StagedCounts = {
  total: number
  unclassified: number
  review: number
  /** 중복 미결정(DUP_CHANGED)만 — 제외/유지 결정 시 감소 */
  dup: number
  /** 중복 전체(제외·유지 결정 포함) — 중복 탭 캡션용 */
  dupTotal?: number
  classified: number
}

type Transaction = {
  memoSaving?: boolean
  id: string
  accountId: string
  txnDate: string
  direction: 'IN' | 'OUT'
  amount: number
  balanceAfter: number | null
  description: string | null
  counterparty: string | null
  approvalNo: string | null
  cancelFlag: string | null
  memo: string | null
  isTransfer: boolean
  excludeFromAnalysis: boolean
  classStatus: FinClassStatus
  matchedRuleId: string | null
  categoryId: string | null
  category: { id: string; name: string; type: string; parent: { name: string } | null } | null
  account: { id: string; name: string; kind: FinAccountKind }
  /** 연결된 부채 상환 정보 */
  liabilityId: string | null
  liability: { id: string; name: string } | null
}

type TransactionSummary = {
  incomeTotal: number
  expenseTotal: number
  net: number
}

// ─── 날짜 포맷 ───────────────────────────────────────────────────────────────

// ─── 메인 컴포넌트 ────────────────────────────────────────────────────────────

// 전체 거래 정렬 가능한 컬럼 키(API sort 파라미터와 1:1).
type TxnSortField =
  | 'txnDate'
  | 'account'
  | 'description'
  | 'amount'
  | 'balanceAfter'
  | 'category'
  | 'classStatus'

// 표와 카드가 교체되어도 행별 저장 순서와 입력 잠금을 유지한다.
async function saveRowMemo(
  scope: 'staging' | 'transactions',
  writes: Map<string, Promise<string | null>>,
  rowId: string,
  memo: string | null,
  update: (patch: { memo?: string | null; memoSaving?: boolean }) => void
) {
  const previous = writes.get(rowId)
  update({ memoSaving: true })
  const write = async () => {
    // 앞선 저장의 실패는 그 호출자에게 전달하고 다음 편집은 재시도할 수 있게 한다.
    if (previous) await previous.catch(() => undefined)
    const res = await fetch(`/api/finance/${scope}/${rowId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memo }),
    })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data?.message ?? '메모 저장 실패')
    }
    update({ memo })
    return memo
  }
  const pending = write()
  writes.set(rowId, pending)
  try {
    await pending
  } finally {
    if (writes.get(rowId) === pending) {
      writes.delete(rowId)
      update({ memoSaving: false })
    }
  }
}

export function TransactionsView() {
  // 카테고리 트리 + 잎 목록
  const [categoryTree, setCategoryTree] = useState<CategoryNode[]>([])
  const leafTargets = useMemo(() => buildClassifyOptions(categoryTree), [categoryTree])
  // 필터 콤보 옵션 — 대분류 선택 가능 + 미분류 sentinel(분류용 leafTargets와 분리).
  const filterCatOptions = useMemo(() => buildFilterCategoryOptions(categoryTree), [categoryTree])

  // 계좌 목록 (전체 거래 출처 필터)
  const [accounts, setAccounts] = useState<
    {
      id: string
      name: string
      kind: FinAccountKind
      institution: string | null
      accountNumber: string | null
    }[]
  >([])

  // 스테이징 상태
  const [stagingRows, setStagingRows] = useState<StagedRow[]>([])
  // 같은 행에서 blur 저장과 분류가 겹쳐도 마지막으로 저장된 메모를 사용한다.
  const memoWrites = useRef(new Map<string, Promise<string | null>>())
  const txnMemoWrites = useRef(new Map<string, Promise<string | null>>())
  const classifyRequest = useRef(0)
  const [stagingCounts, setStagingCounts] = useState<StagedCounts>({
    total: 0,
    unclassified: 0,
    review: 0,
    dup: 0,
    classified: 0,
  })
  const [stagingTab, setStagingTab] = useState<string>('all')
  const [stagingQ, setStagingQ] = useState('')
  const [stagingLoading, setStagingLoading] = useState(true)

  // 확정 거래 상태
  const [txnRows, setTxnRows] = useState<Transaction[]>([])
  const [txnTotal, setTxnTotal] = useState(0)
  const [txnLoadingMore, setTxnLoadingMore] = useState(false)
  const [txnSummary, setTxnSummary] = useState<TransactionSummary>({
    incomeTotal: 0,
    expenseTotal: 0,
    net: 0,
  })
  const [txnLoading, setTxnLoading] = useState(false)

  // 딥링크(현금흐름 상세 → 거래내역): URL 쿼리로 기간·계정과목·방향 필터 초기화.
  const searchParams = useSearchParams()

  // 필터 (전체 거래) — 'all'은 파라미터 미포함 센티넬. 초기값은 딥링크 파라미터에서 주입.
  const [filterQ, setFilterQ] = useState('')
  const [filterAccountId, setFilterAccountId] = useState('')
  // 계정과목 필터 — 다중 선택(리프 id | 대분류 id | 미분류 sentinel). 대분류면 서버가 자손 확장.
  // 딥링크 초기값: categoryIds(콤마) + categoryId(단일) + uncategorized=1 → sentinel 를 합집합으로.
  const [filterCategoryIds, setFilterCategoryIds] = useState<string[]>(() => {
    const ids = new Set<string>()
    const multi = searchParams.get('categoryIds')
    if (multi)
      multi
        .split(',')
        .filter(Boolean)
        .forEach((id) => ids.add(id))
    const single = searchParams.get('categoryId')
    if (single) ids.add(single)
    if (searchParams.get('uncategorized') === '1') ids.add(UNCATEGORIZED_OPTION_ID)
    return [...ids]
  })
  const [filterDirection, setFilterDirection] = useState<'all' | 'IN' | 'OUT'>(() => {
    const d = searchParams.get('direction')
    return d === 'IN' || d === 'OUT' ? d : 'all'
  })
  // 기간 필터(YYYY-MM-DD) — 필터 바 날짜 입력칸으로 편집.
  const [dateFrom, setDateFrom] = useState(() => searchParams.get('from') ?? '')
  const [dateTo, setDateTo] = useState(() => searchParams.get('to') ?? '')
  // 이체 제외 — 필터 바 표준 토글. 딥링크(excludeTransfer=1)만 초기 ON, 직접 진입은 OFF.
  const [filterExcludeTransfer, setFilterExcludeTransfer] = useState(
    () => searchParams.get('excludeTransfer') === '1'
  )
  // 분석 제외 범위 — 전체/분석 대상/분석 제외. 현금흐름 딥링크(scope=included)가 초기값을 준다.
  const [filterScope, setFilterScope] = useState<'all' | 'included' | 'excluded'>(() => {
    const s = searchParams.get('scope')
    return s === 'included' || s === 'excluded' ? s : 'all'
  })
  // 현금흐름 토글 on 상태에서 온 딥링크 — 요약 합계에 분석 제외 포함(셀 값과 일치).
  // 숨은 상태가 되지 않도록 요약 옆 칩으로 표시하고, X로 해제하면 기본 합계(분석 제외 빼고)로 돌아간다.
  const [linkIncludeExcluded, setLinkIncludeExcluded] = useState(
    () => searchParams.get('includeExcluded') === '1'
  )
  // 딥링크 진입 여부 — 스테이징 대신 전체 거래 탭을 강제로 연다.
  const hasDeepLink = useMemo(() => {
    for (const k of [
      'from',
      'to',
      'direction',
      'categoryId',
      'categoryIds',
      'uncategorized',
      'scope',
    ]) {
      if (searchParams.get(k)) return true
    }
    return false
  }, [searchParams])
  // 정렬(전체 거래) — 컬럼 헤더 클릭. 서버사이드(전체 데이터셋 정확).
  const [txnSort, setTxnSort] = useState<{ field: TxnSortField; order: 'asc' | 'desc' }>({
    field: 'txnDate',
    order: 'desc',
  })

  // 메인 탭 — 초기값은 로드 후 결정
  const [mainTab, setMainTab] = useState<'staging' | 'transactions'>('staging')
  const [mainTabReady, setMainTabReady] = useState(false)

  // 커밋 다이얼로그
  const [commitDialogOpen, setCommitDialogOpen] = useState(false)
  const [committing, setCommitting] = useState(false)

  // 분류 직후 동일 적요 자동 적용 다이얼로그 — 분류 확인 팝업의 메모도 함께 전파
  const [autoApply, setAutoApply] = useState<{
    categoryId: string
    siblingIds: string[]
    memo: string | null
  } | null>(null)

  // 분류 확인 팝업(스테이징 전용) — 규칙 저장 여부(기본 해제) + 메모 입력 후 적용
  const [classifyConfirm, setClassifyConfirm] = useState<{
    rowId: string
    categoryId: string
    categoryLabel: string
    memo: string | null
    /** 규칙 저장 시 기존 규칙과의 관계 조회용 행 정보 */
    noticeParams: Omit<RuleNoticeParams, 'categoryId'> | null
  } | null>(null)
  const [classifySaving, setClassifySaving] = useState(false)

  // 카테고리 트리 로드 — 실패는 토스트로 가시화(빈 드롭다운 미스터리 방지)
  const loadCategories = useCallback(async () => {
    try {
      const res = await fetch('/api/finance/categories')
      if (!res.ok) {
        toast.error('계정과목을 불러오지 못했습니다. 새로고침 해주세요')
        return
      }
      const data = await res.json()
      setCategoryTree(data.tree ?? [])
    } catch {
      toast.error('계정과목을 불러오지 못했습니다. 새로고침 해주세요')
    }
  }, [])

  // 계좌 목록 로드 (출처 필터 옵션)
  const loadAccounts = useCallback(async () => {
    try {
      const res = await fetch('/api/finance/accounts')
      if (!res.ok) return
      const data = await res.json()
      setAccounts(
        (data.accounts ?? []).map(
          (a: {
            id: string
            name: string
            kind: FinAccountKind
            institution: string | null
            accountNumber: string | null
          }) => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            institution: a.institution ?? null,
            accountNumber: a.accountNumber ?? null,
          })
        )
      )
    } catch {
      // 조용히 실패
    }
  }, [])

  // 스테이징 조회
  const loadStaging = useCallback(async (tab: string = 'all', q: string = '') => {
    classifyRequest.current++
    setStagingLoading(true)
    try {
      if (memoWrites.current.size) await Promise.allSettled(memoWrites.current.values())
      const params = new URLSearchParams({ tab })
      if (q.trim()) params.set('q', q.trim())
      const res = await fetch(`/api/finance/staging?${params}`)
      if (!res.ok) throw new Error('스테이징 조회 실패')
      const data = await res.json()
      setStagingRows(data.rows ?? [])
      setStagingCounts(
        data.counts ?? { total: 0, unclassified: 0, review: 0, dup: 0, classified: 0 }
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '스테이징 조회 실패')
    } finally {
      setStagingLoading(false)
    }
  }, [])

  // 확정 거래 조회 (skip=0이면 초기/리셋, skip>0이면 추가 로드)
  const loadTransactions = useCallback(
    async (skip = 0) => {
      if (skip === 0) {
        setTxnLoading(true)
      } else {
        setTxnLoadingMore(true)
      }
      try {
        const params = new URLSearchParams()
        if (txnMemoWrites.current.size) await Promise.allSettled(txnMemoWrites.current.values())
        if (filterQ) params.set('q', filterQ)
        if (filterAccountId) params.set('accountId', filterAccountId)
        // 계정과목(다중): 미분류 sentinel → uncategorized, 그 외 id들 → categoryIds(+대분류 자손 확장).
        {
          const catIds = filterCategoryIds.filter((id) => id !== UNCATEGORIZED_OPTION_ID)
          if (filterCategoryIds.includes(UNCATEGORIZED_OPTION_ID)) params.set('uncategorized', '1')
          if (catIds.length) {
            params.set('categoryIds', catIds.join(','))
            params.set('expandCategory', '1')
          }
        }
        if (filterDirection !== 'all') params.set('direction', filterDirection)
        if (dateFrom) params.set('from', dateFrom)
        if (dateTo) params.set('to', dateTo)
        if (filterExcludeTransfer) params.set('excludeTransfer', '1')
        if (filterScope !== 'all') params.set('scope', filterScope)
        if (linkIncludeExcluded) params.set('includeExcluded', '1')
        params.set('sort', txnSort.field)
        params.set('order', txnSort.order)
        if (skip > 0) params.set('skip', String(skip))
        const res = await fetch(`/api/finance/transactions?${params}`)
        if (!res.ok) throw new Error('거래 내역 조회 실패')
        const data = await res.json()
        if (skip === 0) {
          setTxnRows(data.rows ?? [])
        } else {
          setTxnRows((prev) => [...prev, ...(data.rows ?? [])])
        }
        setTxnTotal(data.total ?? 0)
        setTxnSummary(data.summary ?? { incomeTotal: 0, expenseTotal: 0, net: 0 })
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '거래 내역 조회 실패')
      } finally {
        if (skip === 0) {
          setTxnLoading(false)
        } else {
          setTxnLoadingMore(false)
        }
      }
    },
    [
      filterQ,
      filterAccountId,
      filterCategoryIds,
      filterDirection,
      dateFrom,
      dateTo,
      filterExcludeTransfer,
      filterScope,
      linkIncludeExcluded,
      txnSort.field,
      txnSort.order,
    ]
  )

  // 초기 로드
  useEffect(() => {
    void loadCategories()
    void loadAccounts()
    void loadStaging('all').then(() => {
      // counts 반영 후 탭 결정
      setMainTabReady(true)
    })
  }, [loadCategories, loadAccounts, loadStaging])

  // 기본 탭 결정 — mainTabReady 시점(스테이징 counts 확정)에 정확히 1회.
  // 딥링크 진입=전체 거래 강제. ref 게이트로 이후 스테이징 분류에 의한 재강제 방지.
  const tabInitializedRef = useRef(false)
  useEffect(() => {
    if (!mainTabReady || tabInitializedRef.current) return
    tabInitializedRef.current = true
    setMainTab(hasDeepLink ? 'transactions' : stagingCounts.total > 0 ? 'staging' : 'transactions')
  }, [mainTabReady, stagingCounts.total, hasDeepLink])

  // 전체 거래 탭 전환 시 조회
  useEffect(() => {
    if (mainTab === 'transactions') {
      void loadTransactions()
    }
  }, [mainTab]) // eslint-disable-line react-hooks/exhaustive-deps

  // 정렬 변경 시 재조회(전체 거래 탭에서만). 필터는 검색 버튼으로 명시 조회하지만 정렬은 즉시 반영.
  useEffect(() => {
    if (mainTab === 'transactions') {
      void loadTransactions(0)
    }
  }, [txnSort.field, txnSort.order]) // eslint-disable-line react-hooks/exhaustive-deps

  // 컬럼 헤더 클릭: 같은 컬럼이면 방향 토글, 다른 컬럼이면 기본 방향(일자·금액·잔액=desc, 텍스트=asc).
  const handleTxnSort = useCallback((field: TxnSortField) => {
    setTxnSort((prev) =>
      prev.field === field
        ? { field, order: prev.order === 'asc' ? 'desc' : 'asc' }
        : {
            field,
            order:
              field === 'txnDate' || field === 'amount' || field === 'balanceAfter'
                ? 'desc'
                : 'asc',
          }
    )
  }, [])

  // 스테이징 하위 탭 변경
  const handleStagingTabChange = (tab: string) => {
    setStagingTab(tab)
    void loadStaging(tab, stagingQ)
  }

  // 스테이징 검색 — 확정 거래 검색과 동일하게 Enter로 실행(입력마다 재조회 안 함)
  const handleStagingSearch = () => {
    void loadStaging(stagingTab, stagingQ)
  }

  // 스테이징 categoryId 선택 — 즉시 저장 대신 확인 팝업(규칙 저장 여부 + 메모)을 연다.
  // CategorySelect·추천(SuggestCell) 적용 모두 이 경로를 탄다.
  const handleStagingClassify = async (rowId: string, categoryId: string) => {
    const request = ++classifyRequest.current
    const row = stagingRows.find((r) => r.id === rowId)
    if (!row) return
    let memo = row.memo
    try {
      let pending = memoWrites.current.get(rowId)
      while (pending) {
        memo = await pending
        pending = memoWrites.current.get(rowId)
      }
    } catch {
      // MemoCell에서 오류를 알리고 원래 값으로 복원한다.
      return
    }
    if (request !== classifyRequest.current) return
    setClassifyConfirm({
      rowId,
      categoryId,
      categoryLabel: comboOptionLabel(leafTargets, categoryId) || '선택한 계정과목',
      memo,
      noticeParams: {
        accountId: row.accountId,
        direction: row.direction,
        description: row.description,
        counterparty: row.counterparty,
      },
    })
  }

  // 분류 확인 팝업 적용 — learn=규칙 저장 체크값, 메모 함께 저장(규칙 저장 시 규칙에도 반영)
  const handleClassifyConfirmApply = async (learn: boolean, memoInput: string) => {
    if (!classifyConfirm) return
    const { rowId, categoryId } = classifyConfirm
    const memo = memoInput.trim() === '' ? null : memoInput.trim()
    setClassifySaving(true)
    try {
      const res = await fetch(`/api/finance/staging/${rowId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryId, learn, memo }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message ?? '분류 저장 실패')
      setClassifyConfirm(null)
      void loadStaging(stagingTab, stagingQ)
      // 동일 적요+동일 방향 미처리 행이 있으면 자동 적용 여부를 물음(메모도 함께 전파)
      const siblingIds: string[] = Array.isArray(data?.siblingIds) ? data.siblingIds : []
      if (siblingIds.length > 0) setAutoApply({ categoryId, siblingIds, memo })
      else if (learn) toast.success('동일 적요는 다음부터 자동 분류됩니다')
      else toast.success('분류가 저장되었습니다')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '분류 저장 실패')
    } finally {
      setClassifySaving(false)
    }
  }

  // 일괄 처리(bulk 엔드포인트) — 계정과목 분류 또는 중복 처리
  const applyBulk = useCallback(
    async (payload: {
      ids: string[]
      categoryId?: string
      resolution?: FinStagedResolution
      memo?: string | null
    }) => {
      const res = await fetch('/api/finance/staging/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message ?? '일괄 처리 실패')
      return (data?.updated as number) ?? 0
    },
    []
  )

  const handleBulkClassify = async (ids: string[], categoryId: string) => {
    try {
      const n = await applyBulk({ ids, categoryId })
      toast.success(`${n}건에 계정과목을 적용했습니다`)
      void loadStaging(stagingTab, stagingQ)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '일괄 처리 실패')
    }
  }

  const handleBulkResolution = async (ids: string[], resolution: FinStagedResolution) => {
    try {
      const n = await applyBulk({ ids, resolution })
      toast.success(resolution === 'DUP_SAME' ? `${n}건 제외 처리` : `${n}건 유지 처리`)
      void loadStaging(stagingTab, stagingQ)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '일괄 처리 실패')
    }
  }

  const handleAutoApplyConfirm = async () => {
    if (!autoApply) return
    try {
      const n = await applyBulk({
        ids: autoApply.siblingIds,
        categoryId: autoApply.categoryId,
        // 메모가 있을 때만 전달 — 없으면 형제 행 기존 메모 유지
        ...(autoApply.memo != null ? { memo: autoApply.memo } : {}),
      })
      toast.success(`동일 적요 ${n}건에 적용했습니다`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '일괄 적용 실패')
    } finally {
      setAutoApply(null)
      void loadStaging(stagingTab, stagingQ)
    }
  }

  // 스테이징 행 삭제(개별·일괄) — 저장 전 대기열에서 물리 제거
  const handleStagingDelete = async (ids: string[]) => {
    try {
      const res = await fetch('/api/finance/staging/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, action: 'delete' }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message ?? '삭제 실패')
      toast.success(`${data.deleted ?? 0}건을 삭제했습니다`)
      void loadStaging(stagingTab, stagingQ)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '삭제 실패')
    }
  }

  // 업로드 파일 단위 삭제 후 갱신 — 저장된 거래까지 지웠으면 전체 거래도 재조회
  const handleImportDeleted = (deletedTransactions: number) => {
    void loadStaging(stagingTab, stagingQ)
    if (deletedTransactions > 0) void loadTransactions()
  }

  // 중복 처리: 유지 → DUP_OVERWRITE(확정 시 계정과목 덮어쓰기), 제외 → DUP_SAME
  const handleDupResolution = async (rowId: string, resolution: FinStagedResolution) => {
    try {
      const res = await fetch(`/api/finance/staging/${rowId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolution }),
      })
      if (!res.ok) throw new Error('처리 저장 실패')
      toast.success(resolution === 'DUP_SAME' ? '제외 처리되었습니다' : '유지로 변경되었습니다')
      void loadStaging(stagingTab, stagingQ)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '처리 저장 실패')
    }
  }

  const handleStagingMemo = (rowId: string, memo: string | null) =>
    saveRowMemo('staging', memoWrites.current, rowId, memo, (patch) =>
      setStagingRows((prev) => prev.map((r) => (r.id === rowId ? { ...r, ...patch } : r)))
    )

  // 스테이징 분석 제외 지정/해제(행 체크·일괄) — 저장 처리 시 확정 거래로 이관된다.
  const handleStagingExclude = async (ids: string[], excludeFromAnalysis: boolean) => {
    try {
      const res = await fetch('/api/finance/staging/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, excludeFromAnalysis }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message ?? '처리 실패')
      const idSet = new Set(ids)
      setStagingRows((prev) =>
        prev.map((r) => (idSet.has(r.id) ? { ...r, excludeFromAnalysis } : r))
      )
      if (ids.length > 1)
        toast.success(
          excludeFromAnalysis
            ? `${data.updated ?? 0}건을 분석 제외로 지정했습니다`
            : `${data.updated ?? 0}건의 분석 제외를 해제했습니다`
        )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '처리 실패')
    }
  }

  const handleTxnMemo = (txnId: string, memo: string | null) =>
    saveRowMemo('transactions', txnMemoWrites.current, txnId, memo, (patch) =>
      setTxnRows((prev) => prev.map((r) => (r.id === txnId ? { ...r, ...patch } : r)))
    )

  // 저장 처리 — 분류완료(CLASSIFIED) 행만 확정 저장(임포트 무관). 미분류·검토는 보류.
  const classifiedCount = stagingCounts.classified
  const heldBack = stagingCounts.unclassified + stagingCounts.review

  const handleCommit = async () => {
    classifyRequest.current++
    setCommitting(true)
    try {
      await Promise.all(memoWrites.current.values())
      const res = await fetch('/api/finance/staging/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 미확정(DRAFT) 임포트 전체의 분류완료 행을 저장 — 표시된 카운트와 일치.
        body: JSON.stringify({}),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message ?? '저장 처리 실패')
      toast.success(
        data.dupCleaned > 0
          ? `분류완료 ${data.committed}건 저장 · 중복 제외 ${data.dupCleaned}건 정리`
          : `분류완료 ${data.committed}건을 저장했습니다`
      )
      setCommitDialogOpen(false)
      void loadStaging(stagingTab, stagingQ) // 잔여(미분류·검토) 갱신
      // 전체 거래 탭으로 전환
      setMainTab('transactions')
      void loadTransactions()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '저장 처리 실패')
    } finally {
      setCommitting(false)
    }
  }

  // 확정 거래 categoryId 변경 → PATCH
  const handleTxnClassify = async (txnId: string, categoryId: string) => {
    try {
      const res = await fetch(`/api/finance/transactions/${txnId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ categoryId }),
      })
      if (!res.ok) throw new Error('분류 저장 실패')
      const json = await res.json().catch(() => ({}))
      toast.success('계정과목이 변경되었습니다')
      // 인라인 분류는 확인 팝업 없이 규칙을 학습하므로, 기존 규칙과 부딪혔으면 사후 안내.
      if (json?.ruleNotice)
        toast.info(
          ruleNoticeText(
            json.ruleNotice,
            comboOptionLabel(leafTargets, categoryId) || '선택한 계정과목'
          )
        )
      void loadTransactions()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '분류 저장 실패')
    }
  }

  // 확정 거래 일괄 처리(bulk 엔드포인트) — 계정과목 분류 / 삭제
  const handleTxnBulkClassify = useCallback(
    async (ids: string[], categoryId: string) => {
      try {
        const res = await fetch('/api/finance/transactions/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, categoryId }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.message ?? '일괄 처리 실패')
        toast.success(`${data.updated ?? 0}건에 계정과목을 적용했습니다`)
        void loadTransactions()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '일괄 처리 실패')
      }
    },
    [loadTransactions]
  )

  const handleTxnBulkDelete = useCallback(
    async (ids: string[]) => {
      try {
        const res = await fetch('/api/finance/transactions/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, action: 'delete' }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.message ?? '삭제 실패')
        toast.success(`${data.deleted ?? 0}건을 삭제했습니다`)
        void loadTransactions()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '삭제 실패')
      }
    },
    [loadTransactions]
  )

  // 확정 거래 부채 상환 일괄 연결/해제
  const handleTxnBulkLinkLiability = useCallback(
    async (ids: string[], liabilityId: string | null) => {
      try {
        const res = await fetch('/api/finance/transactions/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, liabilityId }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.message ?? '연결 실패')
        toast.success(liabilityId ? '부채 상환으로 연결했습니다' : '부채 연결이 해제되었습니다')
        void loadTransactions()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '연결 실패')
      }
    },
    [loadTransactions]
  )

  // 분석 제외 일괄 지정/해제 — 단건 해제(배지 X)도 이 경로를 쓴다.
  const handleTxnBulkExclude = useCallback(
    async (ids: string[], excludeFromAnalysis: boolean) => {
      try {
        const res = await fetch('/api/finance/transactions/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, excludeFromAnalysis }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.message ?? '처리 실패')
        toast.success(
          excludeFromAnalysis
            ? `${data.updated ?? 0}건을 분석 제외로 지정했습니다`
            : `${data.updated ?? 0}건의 분석 제외를 해제했습니다`
        )
        void loadTransactions()
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '처리 실패')
      }
    },
    [loadTransactions]
  )

  // 필터 검색 실행 (skip 리셋)
  const handleTxnSearch = useCallback(() => {
    void loadTransactions(0)
  }, [loadTransactions])

  // 즉시 적용 필터(토글·기간 해제) 재조회 — setState 반영된 최신 loadTransactions로 실행되도록 tick effect 경유.
  const [filterReloadTick, setFilterReloadTick] = useState(0)
  useEffect(() => {
    if (filterReloadTick > 0 && mainTab === 'transactions') void loadTransactions(0)
  }, [filterReloadTick]) // eslint-disable-line react-hooks/exhaustive-deps

  const toggleExcludeTransfer = useCallback((next: boolean) => {
    setFilterExcludeTransfer(next)
    setFilterReloadTick((t) => t + 1)
  }, [])
  const changeScope = useCallback((next: 'all' | 'included' | 'excluded') => {
    setFilterScope(next)
    setFilterReloadTick((t) => t + 1)
  }, [])
  const clearLinkIncludeExcluded = useCallback(() => {
    setLinkIncludeExcluded(false)
    setFilterReloadTick((t) => t + 1)
  }, [])
  const clearDates = useCallback(() => {
    setDateFrom('')
    setDateTo('')
    setFilterReloadTick((t) => t + 1)
  }, [])
  // 계정과목 다중선택 반영(콤보 닫힘·전체 해제) — 즉시 재조회.
  const reloadCategoryFilter = useCallback(() => {
    setFilterReloadTick((t) => t + 1)
  }, [])
  const clearCategories = useCallback(() => {
    setFilterCategoryIds([])
    setFilterReloadTick((t) => t + 1)
  }, [])

  // 더 보기 — 현재 로드된 수 기준으로 다음 페이지 추가 로드
  const handleTxnLoadMore = useCallback(() => {
    void loadTransactions(txnRows.length)
  }, [loadTransactions, txnRows.length])

  return (
    <Tabs
      value={mainTab}
      onValueChange={(v) => {
        classifyRequest.current++
        setMainTab(v as 'staging' | 'transactions')
      }}
      className="space-y-4"
    >
      {/* 긴 목록 스크롤 중에도 탭 전환이 가능하도록 상단 고정 */}
      <div className="sticky top-0 z-30 -mb-2 bg-background pb-2">
        <TabsList className="max-sm:min-h-[50px]">
          <TabsTrigger className="max-sm:min-h-11" value="staging">
            확인·처리
            {stagingCounts.total > 0 && (
              <Badge variant="secondary" className="ml-1.5 text-xs">
                {stagingCounts.total}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger className="max-sm:min-h-11" value="transactions">
            전체 거래
          </TabsTrigger>
        </TabsList>
      </div>

      {/* ── 확인·처리(스테이징) ── */}
      <TabsContent value="staging" className="space-y-3">
        <StagingPanel
          rows={stagingRows}
          counts={stagingCounts}
          loading={stagingLoading}
          tab={stagingTab}
          searchQ={stagingQ}
          onSearchQChange={setStagingQ}
          onSearch={handleStagingSearch}
          leafTargets={leafTargets}
          categoryTree={categoryTree}
          reloadCategories={loadCategories}
          classifiedCount={classifiedCount}
          heldBack={heldBack}
          onTabChange={handleStagingTabChange}
          onClassify={handleStagingClassify}
          onDupResolution={handleDupResolution}
          onMemoSave={handleStagingMemo}
          onExclude={handleStagingExclude}
          onBulkClassify={handleBulkClassify}
          onBulkResolution={handleBulkResolution}
          onDelete={handleStagingDelete}
          onImportDeleted={handleImportDeleted}
          onCommitRequest={() => setCommitDialogOpen(true)}
        />
      </TabsContent>

      {/* ── 전체 거래(확정 내역) ── */}
      <TabsContent value="transactions" className="space-y-3">
        <TransactionsPanel
          rows={txnRows}
          total={txnTotal}
          loadingMore={txnLoadingMore}
          summary={txnSummary}
          loading={txnLoading}
          filterQ={filterQ}
          filterAccountId={filterAccountId}
          filterCategoryIds={filterCategoryIds}
          filterDirection={filterDirection}
          dateFrom={dateFrom}
          dateTo={dateTo}
          onDateFromChange={setDateFrom}
          onDateToChange={setDateTo}
          filterExcludeTransfer={filterExcludeTransfer}
          onToggleExcludeTransfer={toggleExcludeTransfer}
          filterScope={filterScope}
          onScopeChange={changeScope}
          sumsIncludeExcluded={linkIncludeExcluded && filterScope !== 'excluded'}
          onClearSumsIncludeExcluded={clearLinkIncludeExcluded}
          onClearDates={clearDates}
          accounts={accounts}
          leafTargets={leafTargets}
          filterCatOptions={filterCatOptions}
          categoryTree={categoryTree}
          reloadCategories={loadCategories}
          onFilterQChange={setFilterQ}
          onFilterAccountIdChange={setFilterAccountId}
          onFilterCategoryIdsChange={setFilterCategoryIds}
          onCategoryFilterClose={reloadCategoryFilter}
          onClearCategories={clearCategories}
          onFilterDirectionChange={setFilterDirection}
          onSearch={handleTxnSearch}
          onLoadMore={handleTxnLoadMore}
          sort={txnSort}
          onSort={handleTxnSort}
          onClassify={handleTxnClassify}
          onMemoSave={handleTxnMemo}
          onBulkClassify={handleTxnBulkClassify}
          onBulkDelete={handleTxnBulkDelete}
          onBulkLinkLiability={handleTxnBulkLinkLiability}
          onBulkExclude={handleTxnBulkExclude}
        />
      </TabsContent>

      {/* ── 커밋 확인 다이얼로그 ── */}
      <Dialog open={commitDialogOpen} onOpenChange={setCommitDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>저장 처리 확인</DialogTitle>
            <DialogDescription>
              분류완료 건만 확정 거래로 저장합니다. 미분류·검토 행은 보류되고, 중복 제외(중복 탭)
              행은 자동 정리됩니다.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between rounded-md border px-3 py-2">
              <span className="text-muted-foreground">분류완료 저장</span>
              <span className="font-mono font-medium">{classifiedCount}건</span>
            </div>
            {heldBack > 0 && (
              <div className="flex justify-between rounded-md border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950">
                <span className="text-amber-700 dark:text-amber-400">보류(미분류·검토)</span>
                <span className="font-mono font-medium text-amber-700 dark:text-amber-400">
                  {heldBack}건
                </span>
              </div>
            )}
            {/* 제외된 중복은 저장 대상이 아니라 정리 대상 — 건수를 따로 보여준다 */}
            {(stagingCounts.dupTotal ?? 0) > 0 && (
              <div className="flex justify-between rounded-md border px-3 py-2">
                <span className="text-muted-foreground">중복 정리(대기열에서 제거)</span>
                <span className="font-mono font-medium">{stagingCounts.dupTotal}건</span>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCommitDialogOpen(false)}
              disabled={committing}
            >
              취소
            </Button>
            <Button onClick={handleCommit} disabled={committing}>
              {committing ? '처리 중...' : '저장 처리'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── 분류 확인(규칙 저장 여부 + 메모) — 스테이징 전용 ── */}
      {classifyConfirm && (
        <ClassifyConfirmDialog
          key={`${classifyConfirm.rowId}:${classifyConfirm.categoryId}`}
          categoryLabel={classifyConfirm.categoryLabel}
          categoryId={classifyConfirm.categoryId}
          noticeParams={classifyConfirm.noticeParams}
          initialMemo={classifyConfirm.memo}
          saving={classifySaving}
          onCancel={() => setClassifyConfirm(null)}
          onApply={handleClassifyConfirmApply}
        />
      )}

      {/* ── 동일 적요 자동 적용 확인 ── */}
      <Dialog open={autoApply !== null} onOpenChange={(open) => !open && setAutoApply(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>동일 적요 자동 적용</DialogTitle>
            <DialogDescription>
              같은 적요·같은 방향의 미처리 내역{' '}
              <strong>{autoApply?.siblingIds.length ?? 0}건</strong>에도 같은 계정과목을 적용할까요?
              (검토 제안도 덮어씁니다.)
              {autoApply?.memo != null && ' 메모도 함께 적용됩니다.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAutoApply(null)}>
              이 건만
            </Button>
            <Button onClick={handleAutoApplyConfirm}>
              {autoApply?.siblingIds.length ?? 0}건에 적용
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Tabs>
  )
}

// ─── 확인·처리 패널 ──────────────────────────────────────────────────────────

function StagingPanel({
  rows,
  counts,
  loading,
  tab,
  searchQ,
  onSearchQChange,
  onSearch,
  leafTargets,
  categoryTree,
  reloadCategories,
  classifiedCount,
  heldBack,
  onTabChange,
  onClassify,
  onDupResolution,
  onMemoSave,
  onExclude,
  onBulkClassify,
  onBulkResolution,
  onDelete,
  onImportDeleted,
  onCommitRequest,
}: {
  rows: StagedRow[]
  counts: StagedCounts
  loading: boolean
  tab: string
  searchQ: string
  onSearchQChange: (q: string) => void
  onSearch: () => void
  leafTargets: ComboOption[]
  categoryTree: CategoryNode[]
  reloadCategories: () => Promise<void>
  classifiedCount: number
  heldBack: number
  onTabChange: (tab: string) => void
  onClassify: (rowId: string, categoryId: string) => void
  onDupResolution: (rowId: string, resolution: FinStagedResolution) => void
  onMemoSave: (rowId: string, memo: string | null) => Promise<void>
  onExclude: (ids: string[], excludeFromAnalysis: boolean) => Promise<void>
  onBulkClassify: (ids: string[], categoryId: string) => Promise<void>
  onBulkResolution: (ids: string[], resolution: FinStagedResolution) => Promise<void>
  onDelete: (ids: string[]) => Promise<void>
  onImportDeleted: (deletedTransactions: number) => void
  onCommitRequest: () => void
}) {
  // DUP_SAME(제외된 중복)은 활성 큐(counts.total)에서 빠진다. 그것만 남으면 total=0 이 되어
  // 어느 탭을 눌러도 "대기 내역 없음"이 뜨고, 중복 배지(미결정만 집계)도 0이라 접근 경로가
  // 사라진다. 실제로 875건이 그렇게 숨은 채 남았다. dupTotal 도 함께 보고 큐를 연다.
  const hasDraft = counts.total > 0 || (counts.dupTotal ?? 0) > 0
  /** 분류완료가 없고 제외된 중복만 남은 상태 — 저장할 건 없지만 정리는 해야 한다 */
  const onlyDupSame = counts.total === 0 && (counts.dupTotal ?? 0) > 0

  // 다중 선택 상태(shift 연속 선택). selectedInView가 현재 탭의 행으로 스코프하므로 탭 전환 시 자연히 정리된다.
  const mobile = useBelowSm()
  const rowIds = rows.map((r) => r.id)
  const {
    selectedIds,
    selectedInView,
    allSelected,
    toggleAt,
    toggleAll,
    clearSelection,
    removeFromSelection,
    checkboxShiftProps,
  } = useShiftSelect(rowIds)
  const runBulkClassify = async (categoryId: string) => {
    await onBulkClassify(selectedInView, categoryId)
    clearSelection()
  }
  const runBulkResolution = async (resolution: FinStagedResolution) => {
    await onBulkResolution(selectedInView, resolution)
    clearSelection()
  }
  const runBulkExclude = async (excludeFromAnalysis: boolean) => {
    await onExclude(selectedInView, excludeFromAnalysis)
    clearSelection()
  }

  // 삭제 확인 — 대상 id 배열(개별=[id], 일괄=선택분). null이면 닫힘.
  const [deleteTarget, setDeleteTarget] = useState<string[] | null>(null)
  const [deleting, setDeleting] = useState(false)
  const runDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      await onDelete(deleteTarget)
      removeFromSelection(deleteTarget)
      setDeleteTarget(null)
    } finally {
      setDeleting(false)
    }
  }

  // 업로드 파일 관리(파일 단위 일괄삭제) 다이얼로그
  const [importDialogOpen, setImportDialogOpen] = useState(false)

  const dupDecided = counts.dupTotal != null ? counts.dupTotal - counts.dup : null

  const renderedRows = rows.map((row, index) => (
    <StagingRow
      key={row.id}
      mobile={mobile}
      row={row}
      selected={selectedIds.has(row.id)}
      onToggleSelect={(checked) => toggleAt(index, checked)}
      checkboxShiftProps={checkboxShiftProps}
      leafTargets={leafTargets}
      categoryTree={categoryTree}
      reloadCategories={reloadCategories}
      onClassify={onClassify}
      onDupResolution={onDupResolution}
      onMemoSave={onMemoSave}
      onExclude={(v) => void onExclude([row.id], v)}
      onDeleteRequest={() => setDeleteTarget([row.id])}
    />
  ))

  return (
    <div className="space-y-3">
      {/* 하위 탭 — 상단 탭과 여백(모바일 50+8px, 그 외 36+8px) 바로 아래 고정 */}
      <div className="sticky top-11 z-20 flex items-center gap-1.5 border-b bg-background pb-2 max-sm:top-[58px] max-sm:flex-wrap">
        {[
          { value: 'all', label: '전체', count: counts.total },
          { value: 'unclassified', label: '미분류', count: counts.unclassified },
          { value: 'review', label: '검토', count: counts.review },
          // 미결정(DUP_CHANGED)이 0이어도 제외된 중복이 남아 있으면 건수를 보여준다.
          // 배지가 0이면 그 탭에 뭔가 있다는 단서가 사라져 875건이 묻힌다.
          { value: 'dup', label: '중복', count: counts.dup || (counts.dupTotal ?? 0) },
          { value: 'classified', label: '완료', count: counts.classified },
        ].map((t) => (
          <button
            key={t.value}
            type="button"
            onClick={() => onTabChange(t.value)}
            className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center max-sm:whitespace-nowrap ${
              tab === t.value
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground'
            }`}
          >
            {t.label}
            {t.count > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  tab === t.value ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted'
                }`}
              >
                {t.count}
              </span>
            )}
          </button>
        ))}
        <div className="flex w-full items-center gap-1.5 sm:contents">
          <Input
            value={searchQ}
            onChange={(e) => onSearchQChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSearch()
            }}
            placeholder="적요 · 상대 · 메모 검색"
            className="ml-auto h-7 max-w-44 text-xs max-sm:min-h-11 max-sm:max-w-none max-sm:flex-1"
          />
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs max-sm:min-h-11"
            onClick={() => setImportDialogOpen(true)}
          >
            업로드 파일 관리
          </Button>
        </div>
      </div>

      {/* 중복 탭 캡션 — 배지(미결정)와 탭 목록(전체)의 차이를 설명 */}
      {tab === 'dup' && dupDecided != null && (counts.dup > 0 || dupDecided > 0) && (
        <p className="text-xs text-muted-foreground">
          미결정 <span className="font-medium text-foreground">{counts.dup}</span>건 ·
          처리됨(제외·유지) <span className="font-medium text-foreground">{dupDecided}</span>건
        </p>
      )}

      {/* 테이블 */}
      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">불러오는 중...</p>
      ) : !hasDraft ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          처리 대기 중인 내역이 없습니다
        </p>
      ) : rows.length === 0 ? (
        <div className="py-8 text-center text-sm text-muted-foreground">
          <p>{searchQ ? `"${searchQ}" 검색 결과가 없습니다` : '해당 탭에 내역이 없습니다'}</p>
          {/* 제외된 중복은 활성 큐에서 빠진다 — 어디에 있는지 알려주지 않으면 사라진 것처럼 보인다 */}
          {!searchQ && tab !== 'dup' && onlyDupSame && (
            <button
              type="button"
              onClick={() => onTabChange('dup')}
              className="mt-1 text-xs text-amber-700 underline underline-offset-2 dark:text-amber-400"
            >
              제외된 중복 {counts.dupTotal}건은 「중복」 탭에 있습니다
            </button>
          )}
        </div>
      ) : mobile ? (
        <div
          className={
            selectedInView.length > 0 ? 'space-y-3 pb-[calc(40vh+7rem)]' : 'space-y-3 pb-24'
          }
        >
          <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-xs">
            <Checkbox
              checked={selectedInView.length > 0 && !allSelected ? 'indeterminate' : allSelected}
              onCheckedChange={toggleAll}
              aria-label="전체 선택"
            />
            전체 선택
          </label>
          {renderedRows}
        </div>
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow className="text-xs">
                <TableHead className="w-9">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={toggleAll}
                    aria-label="전체 선택"
                  />
                </TableHead>
                <TableHead className="w-24">날짜</TableHead>
                <TableHead className="w-28">출처</TableHead>
                <TableHead>적요</TableHead>
                <TableHead className="w-28 text-right">금액</TableHead>
                <TableHead className="w-28 text-right">거래후잔액</TableHead>
                <TableHead className="w-44">계정과목</TableHead>
                <TableHead className="w-24">상태</TableHead>
                <TableHead className="w-28">중복 처리</TableHead>
                <TableHead className="w-16 text-center">분석 제외</TableHead>
                <TableHead className="w-40">메모</TableHead>
                <TableHead className="w-9" />
              </TableRow>
            </TableHeader>
            <TableBody>{renderedRows}</TableBody>
          </Table>
        </div>
      )}

      {/* 하단 저장 처리 버튼 — 스크롤 위치와 무관하게 접근 가능하도록 하단 고정 */}
      <div
        className={`sticky bottom-0 z-20 -mx-1 flex items-center justify-between border-t bg-background px-1 py-2 max-sm:gap-2 ${selectedInView.length > 0 ? 'max-sm:bottom-[calc(40vh+2rem)]' : ''}`}
      >
        <p className="text-xs text-muted-foreground">
          {onlyDupSame ? (
            <>
              제외된 중복 <span className="font-medium text-foreground">{counts.dupTotal}</span>건만
              남았습니다 — 저장할 내역은 없고 대기열만 정리합니다
            </>
          ) : (
            <>
              분류완료 <span className="font-medium text-foreground">{classifiedCount}</span>건 저장
              가능
              {heldBack > 0 && ` · 미처리 ${heldBack}건 보류`}
            </>
          )}
          {searchQ && (
            <span className="ml-1 text-amber-600 dark:text-amber-400">
              — 검색은 화면 표시만 거릅니다. 저장 처리는 검색과 무관하게 대기열 전체를 확정합니다
            </span>
          )}
        </p>
        <Button
          className="max-sm:min-h-11 max-sm:shrink-0"
          onClick={onCommitRequest}
          disabled={classifiedCount === 0 && !onlyDupSame}
          size="sm"
        >
          {onlyDupSame ? '중복 정리' : '저장 처리'}
        </Button>
      </div>

      {/* 다중 선택 일괄 처리 바 */}
      <StagingBulkBar
        mobile={mobile}
        selectedCount={selectedInView.length}
        leafTargets={leafTargets}
        refundType={uniformRefundType(rows, selectedIds)}
        onClassify={runBulkClassify}
        onResolution={runBulkResolution}
        onExclude={runBulkExclude}
        onDeleteRequest={() => setDeleteTarget(selectedInView)}
        onClear={clearSelection}
      />

      {/* 스테이징 삭제 확인 */}
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>처리 대기 내역 삭제</DialogTitle>
            <DialogDescription>
              선택한 <strong>{deleteTarget?.length ?? 0}건</strong>을 삭제합니다. 저장 전
              대기열에서만 제거되며, 같은 파일을 다시 업로드하면 복구됩니다.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              취소
            </Button>
            <Button variant="destructive" onClick={() => void runDelete()} disabled={deleting}>
              {deleting ? '삭제 중...' : `${deleteTarget?.length ?? 0}건 삭제`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 업로드 파일 관리(파일 단위 일괄삭제) */}
      <ImportDeleteDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        onDeleted={onImportDeleted}
      />
    </div>
  )
}

// ─── 다중 선택 일괄 처리 바 ────────────────────────────────────────────────────

/**
 * 선택 행의 금액 방향이 하나로 일치할 때 환불 탭(OUT→수익, IN→비용)을 정한다(기본 탭·안내용).
 * 방향이 섞였거나 선택이 없으면 null.
 */
function uniformRefundType(
  rows: { id: string; direction: 'IN' | 'OUT' }[],
  selectedIds: Set<string>
): FinCategoryType | null {
  let dir: 'IN' | 'OUT' | null = null
  for (const r of rows) {
    if (!selectedIds.has(r.id)) continue
    if (dir === null) dir = r.direction
    else if (dir !== r.direction) return null
  }
  if (dir === null) return null
  return dir === 'OUT' ? 'INCOME' : 'EXPENSE'
}

function StagingBulkBar({
  selectedCount,
  mobile,
  leafTargets,
  refundType,
  onClassify,
  onResolution,
  onExclude,
  onDeleteRequest,
  onClear,
}: {
  selectedCount: number
  mobile: boolean
  leafTargets: ComboOption[]
  refundType: FinCategoryType | null
  onClassify: (categoryId: string) => Promise<void>
  onResolution: (resolution: FinStagedResolution) => Promise<void>
  onExclude: (excludeFromAnalysis: boolean) => Promise<void>
  onDeleteRequest: () => void
  onClear: () => void
}) {
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  return (
    <FloatingActionBar
      className="max-sm:max-h-[40vh] max-sm:max-w-full max-sm:overflow-y-auto max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      open={selectedCount > 0}
      onClear={onClear}
      clearDisabled={busy}
      actions={
        <>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-background/70">계정과목</span>
            <CategoryCombobox
              touchFriendly={mobile}
              options={leafTargets}
              value={null}
              onChange={(id) => void run(() => onClassify(id))}
              placeholder="일괄 분류"
              triggerClassName="h-8 w-44 border-background/20 bg-background/10 text-xs text-background"
              disabled={busy}
              groupByType
              defaultType={refundType === 'INCOME' ? 'EXPENSE' : 'INCOME'}
              refundType={refundType}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={floatingActionButtonClass}
            onClick={() => void run(() => onResolution('DUP_SAME'))}
            disabled={busy}
          >
            제외
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={floatingActionButtonClass}
            onClick={() => void run(() => onResolution('DUP_OVERWRITE'))}
            disabled={busy}
          >
            유지
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={floatingActionButtonClass}
            onClick={() => void run(() => onExclude(true))}
            disabled={busy}
          >
            분석 제외 지정
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={floatingActionButtonClass}
            onClick={() => void run(() => onExclude(false))}
            disabled={busy}
          >
            분석 제외 해제
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 gap-1 px-2.5 text-xs text-red-300 hover:bg-red-500/20 hover:text-red-200"
            onClick={onDeleteRequest}
            disabled={busy}
          >
            <Trash2 className="size-3.5" />
            삭제
          </Button>
        </>
      }
    >
      <span className="text-sm font-semibold">{selectedCount}개 선택됨</span>
    </FloatingActionBar>
  )
}

// ─── 스테이징 행 ──────────────────────────────────────────────────────────────

function StagingRow({
  row,
  mobile,
  selected,
  onToggleSelect,
  checkboxShiftProps,
  leafTargets,
  categoryTree,
  reloadCategories,
  onClassify,
  onDupResolution,
  onMemoSave,
  onExclude,
  onDeleteRequest,
}: {
  mobile: boolean
  row: StagedRow
  selected: boolean
  onToggleSelect: (checked: boolean) => void
  checkboxShiftProps: ReturnType<typeof useShiftSelect>['checkboxShiftProps']
  leafTargets: ComboOption[]
  categoryTree: CategoryNode[]
  reloadCategories: () => Promise<void>
  onClassify: (rowId: string, categoryId: string) => void
  onDupResolution: (rowId: string, resolution: FinStagedResolution) => void
  onMemoSave: (rowId: string, memo: string | null) => Promise<void>
  onExclude: (excludeFromAnalysis: boolean) => void
  onDeleteRequest: () => void
}) {
  const isDup =
    row.resolution === 'DUP_SAME' ||
    row.resolution === 'DUP_CHANGED' ||
    row.resolution === 'DUP_OVERWRITE'
  const statusBadge = classStatusBadge(row.classStatus)

  const classification = (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <CategorySelect
          value={row.categoryId}
          options={leafTargets}
          categoryTree={categoryTree}
          reloadCategories={reloadCategories}
          onSelect={(categoryId) => onClassify(row.id, categoryId)}
          direction={row.direction}
          mobile={mobile}
        />
        {/* 규칙 힌트 */}
        {row.matchedRuleId && row.category && (
          <span className="shrink-0 text-[10px] whitespace-nowrap text-muted-foreground">규칙</span>
        )}
      </div>
      {row.classStatus !== 'CLASSIFIED' && (
        <SuggestCell
          rowId={row.id}
          mobile={mobile}
          ruleSuggestion={row.ruleSuggestion}
          onApply={(categoryId) => onClassify(row.id, categoryId)}
        />
      )}
      {/* 중복 행의 기존 분류 — 적요와 달리 저장 시 자동으로 덮이지 않는다.
              기존 분류가 있으면 유지되고, 「유지」(DUP_OVERWRITE)를 누른 행만 교체된다. */}
      {row.prev?.categoryName && row.prev.categoryName !== row.category?.name && (
        <span className="block text-[10px] text-amber-600 dark:text-amber-400">
          기존:{' '}
          {row.prev.categoryParentName
            ? `${row.prev.categoryParentName} › ${row.prev.categoryName}`
            : row.prev.categoryName}
          {row.resolution === 'DUP_OVERWRITE' ? ' (교체됨)' : ' (유지됨)'}
        </span>
      )}
    </div>
  )
  const memoField = (
    <MemoCell
      key={row.memo ?? ''}
      saving={row.memoSaving}
      memo={row.memo}
      onSave={(m) => onMemoSave(row.id, m)}
      mobile={mobile}
    />
  )

  if (mobile) {
    return (
      <MobileTransactionCard
        label={finTxnLabel(row)}
        selected={selected}
        muted={isDup && row.resolution === 'DUP_SAME'}
        selection={
          <label
            className="flex size-11 shrink-0 cursor-pointer items-center justify-center"
            aria-label="행 선택"
          >
            <Checkbox
              checked={selected}
              onCheckedChange={(v) => onToggleSelect(v === true)}
              {...checkboxShiftProps}
              aria-label="행 선택"
            />
          </label>
        }
        amount={
          <span
            className={
              row.direction === 'OUT'
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }
          >
            {row.direction === 'OUT' ? '-' : '+'}
            {formatWon(row.amount)}
          </span>
        }
        details={
          <>
            <span className="font-mono">{ymdOf(row.txnDate)}</span>
            <span>
              {accountKindLabel(row.account.kind)} · {row.account.name}
            </span>
            <span className="w-full">
              거래후잔액{' '}
              <span className="font-mono tabular-nums">
                {row.balanceAfter != null ? formatWon(row.balanceAfter) : '—'}
              </span>
            </span>
            {row.prev && finTxnLabel(row.prev) !== finTxnLabel(row) && (
              <span className="w-full text-amber-700 dark:text-amber-400">
                변경 전: {finTxnLabel(row.prev)}
              </span>
            )}
          </>
        }
        status={
          <Badge variant="outline" className={`text-xs ${statusBadge.className}`}>
            {statusBadge.label}
          </Badge>
        }
        classification={classification}
        memo={memoField}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            {isDup && (
              <>
                <Badge
                  variant="outline"
                  className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
                >
                  중복
                </Badge>
                <Button
                  variant="outline"
                  className="min-h-11 min-w-11 text-xs"
                  onClick={() => onDupResolution(row.id, 'DUP_OVERWRITE')}
                >
                  유지
                </Button>
                {row.resolution !== 'DUP_SAME' && (
                  <Button
                    variant="ghost"
                    className="min-h-11 min-w-11 text-xs"
                    onClick={() => onDupResolution(row.id, 'DUP_SAME')}
                  >
                    제외
                  </Button>
                )}
              </>
            )}
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <Checkbox
                checked={row.excludeFromAnalysis}
                onCheckedChange={(v) => onExclude(v === true)}
                aria-label="분석 제외"
              />
              분석 제외
            </label>
          </div>
        }
        onDelete={onDeleteRequest}
        deleteLabel="행 삭제"
      />
    )
  }

  return (
    <TableRow
      data-state={selected ? 'selected' : undefined}
      className={isDup && row.resolution === 'DUP_SAME' ? 'opacity-50' : ''}
    >
      {/* 선택 — shift+클릭 연속 선택 */}
      <TableCell className="select-none">
        <Checkbox
          checked={selected}
          onCheckedChange={(v) => onToggleSelect(v === true)}
          {...checkboxShiftProps}
          aria-label="행 선택"
        />
      </TableCell>

      {/* 날짜 */}
      <TableCell className="font-mono text-xs">{ymdOf(row.txnDate)}</TableCell>

      {/* 출처 칩 */}
      <TableCell>
        <span className="inline-flex max-w-[150px] items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
          <span className="shrink-0 text-muted-foreground">
            {accountKindLabel(row.account.kind)}
          </span>
          <span className="truncate font-medium" title={row.account.name}>
            {row.account.name}
          </span>
        </span>
      </TableCell>

      {/* 적요 — 중복 행은 기존 확정 거래 값이 어떻게 바뀌는지 함께 보여준다 */}
      <TableCell>
        <span className="block max-w-[280px] truncate text-xs" title={finTxnLabel(row)}>
          {finTxnLabel(row)}
        </span>
        {row.prev && finTxnLabel(row.prev) !== finTxnLabel(row) && (
          <span
            className="mt-0.5 block max-w-[280px] truncate text-[10px] text-amber-600 dark:text-amber-400"
            title={`저장 시 "${finTxnLabel(row.prev)}" → "${finTxnLabel(row)}" 로 바뀝니다`}
          >
            변경 전: {finTxnLabel(row.prev)}
          </span>
        )}
      </TableCell>

      {/* 금액 */}
      <TableCell className="text-right">
        <span
          className={`font-mono text-xs font-medium ${
            row.direction === 'OUT'
              ? 'text-red-600 dark:text-red-400'
              : 'text-emerald-700 dark:text-emerald-400'
          }`}
        >
          {row.direction === 'OUT' ? '-' : '+'}
          {formatWon(row.amount)}
        </span>
      </TableCell>

      {/* 거래후잔액 (은행 임포트만 존재, 없으면 —) */}
      <TableCell className="text-right font-mono text-xs text-muted-foreground">
        {row.balanceAfter != null ? formatWon(row.balanceAfter) : '—'}
      </TableCell>

      {/* 계정과목 inline Select (+ 계정과목 추가 팝업) + 미분류 시 AI 추천 */}
      <TableCell>{classification}</TableCell>

      {/* 상태 배지 */}
      <TableCell>
        <Badge variant="outline" className={`text-xs ${statusBadge.className}`}>
          {statusBadge.label}
        </Badge>
      </TableCell>

      {/* 중복 처리 */}
      <TableCell>
        {isDup ? (
          <div className="flex items-center gap-1">
            <Badge
              variant="outline"
              className="border-amber-200 bg-amber-50 text-[10px] text-amber-700 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400"
            >
              중복
            </Badge>
            {row.resolution === 'DUP_SAME' ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => onDupResolution(row.id, 'DUP_OVERWRITE')}
                className="h-6 px-2 text-xs"
              >
                유지
              </Button>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => onDupResolution(row.id, 'DUP_OVERWRITE')}
                  className="h-6 px-2 text-xs"
                >
                  유지
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => onDupResolution(row.id, 'DUP_SAME')}
                  className="h-6 px-2 text-xs text-muted-foreground"
                >
                  제외
                </Button>
              </>
            )}
          </div>
        ) : null}
      </TableCell>

      {/* 분석 제외 — 클릭 즉시 저장 */}
      <TableCell className="text-center">
        <Checkbox
          checked={row.excludeFromAnalysis}
          onCheckedChange={(v) => onExclude(v === true)}
          aria-label="분석 제외"
        />
      </TableCell>

      {/* 메모 */}
      <TableCell>{memoField}</TableCell>

      {/* 삭제 */}
      <TableCell>
        <Button
          size="icon"
          variant="ghost"
          onClick={onDeleteRequest}
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          aria-label="행 삭제"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </TableCell>
    </TableRow>
  )
}

// ─── 전체 거래 패널 ───────────────────────────────────────────────────────────

// ─── 정렬 가능한 컬럼 헤더 ─────────────────────────────────────────────────────

function SortHeader({
  label,
  field,
  sort,
  onSort,
  className,
  align = 'left',
}: {
  label: string
  field: TxnSortField
  sort: { field: TxnSortField; order: 'asc' | 'desc' }
  onSort: (field: TxnSortField) => void
  className?: string
  align?: 'left' | 'right'
}) {
  const active = sort.field === field
  return (
    <TableHead className={className}>
      <button
        type="button"
        onClick={() => onSort(field)}
        className={`inline-flex w-full items-center gap-1 hover:text-foreground ${
          align === 'right' ? 'justify-end' : ''
        }`}
        aria-label={`${label} 정렬`}
      >
        <span>{label}</span>
        {active ? (
          sort.order === 'asc' ? (
            <ArrowUp className="size-3" />
          ) : (
            <ArrowDown className="size-3" />
          )
        ) : (
          <ChevronsUpDown className="size-3 text-muted-foreground/40" />
        )}
      </button>
    </TableHead>
  )
}

function MobileTransactionSort({
  sort,
  onSort,
}: {
  sort: { field: TxnSortField; order: 'asc' | 'desc' }
  onSort: (field: TxnSortField) => void
}) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <label className="flex min-w-0 flex-1 items-center gap-2">
        정렬
        <select
          aria-label="정렬 기준"
          value={sort.field}
          onChange={(event) => onSort(event.target.value as TxnSortField)}
          className="h-11 min-w-0 flex-1 rounded-md border bg-background px-2"
        >
          <option value="txnDate">날짜</option>
          <option value="account">출처</option>
          <option value="description">적요</option>
          <option value="amount">금액</option>
          <option value="balanceAfter">거래후잔액</option>
          <option value="category">계정과목</option>
          <option value="classStatus">상태</option>
        </select>
      </label>
      <Button
        variant="outline"
        className="min-h-11 min-w-11 text-xs"
        onClick={() => onSort(sort.field)}
        aria-label="정렬 방향 전환"
      >
        {sort.order === 'asc' ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
        {sort.order === 'asc' ? '오름차순' : '내림차순'}
      </Button>
    </div>
  )
}

function TransactionsPanel({
  rows,
  total,
  loadingMore,
  summary,
  loading,
  filterQ,
  filterAccountId,
  filterCategoryIds,
  filterDirection,
  dateFrom,
  dateTo,
  onDateFromChange,
  onDateToChange,
  filterExcludeTransfer,
  onToggleExcludeTransfer,
  filterScope,
  onScopeChange,
  sumsIncludeExcluded,
  onClearSumsIncludeExcluded,
  onClearDates,
  accounts,
  leafTargets,
  filterCatOptions,
  categoryTree,
  reloadCategories,
  onFilterQChange,
  onFilterAccountIdChange,
  onFilterCategoryIdsChange,
  onCategoryFilterClose,
  onClearCategories,
  onFilterDirectionChange,
  onSearch,
  onLoadMore,
  sort,
  onSort,
  onClassify,
  onMemoSave,
  onBulkClassify,
  onBulkDelete,
  onBulkLinkLiability,
  onBulkExclude,
}: {
  rows: Transaction[]
  total: number
  loadingMore: boolean
  summary: TransactionSummary
  loading: boolean
  filterQ: string
  filterAccountId: string
  filterCategoryIds: string[]
  filterDirection: 'all' | 'IN' | 'OUT'
  dateFrom: string
  dateTo: string
  onDateFromChange: (v: string) => void
  onDateToChange: (v: string) => void
  filterExcludeTransfer: boolean
  onToggleExcludeTransfer: (next: boolean) => void
  filterScope: 'all' | 'included' | 'excluded'
  onScopeChange: (next: 'all' | 'included' | 'excluded') => void
  /** 요약 합계에 분석 제외 포함 중(현금흐름 토글 on 딥링크). */
  sumsIncludeExcluded: boolean
  onClearSumsIncludeExcluded: () => void
  onClearDates: () => void
  sort: { field: TxnSortField; order: 'asc' | 'desc' }
  onSort: (field: TxnSortField) => void
  accounts: {
    id: string
    name: string
    kind: FinAccountKind
    institution: string | null
    accountNumber: string | null
  }[]
  leafTargets: ComboOption[]
  filterCatOptions: ComboOption[]
  categoryTree: CategoryNode[]
  reloadCategories: () => Promise<void>
  onFilterQChange: (v: string) => void
  onFilterAccountIdChange: (v: string) => void
  onFilterCategoryIdsChange: (ids: string[]) => void
  onCategoryFilterClose: () => void
  onClearCategories: () => void
  onFilterDirectionChange: (v: 'all' | 'IN' | 'OUT') => void
  onSearch: () => void
  onLoadMore: () => void
  onClassify: (txnId: string, categoryId: string) => void
  onMemoSave: (txnId: string, memo: string | null) => Promise<void>
  onBulkClassify: (ids: string[], categoryId: string) => Promise<void>
  onBulkDelete: (ids: string[]) => Promise<void>
  onBulkLinkLiability: (ids: string[], liabilityId: string | null) => Promise<void>
  onBulkExclude: (ids: string[], excludeFromAnalysis: boolean) => Promise<void>
}) {
  // 다중 선택(shift 연속 선택) — selectedInView가 현재 행으로 스코프하므로 필터/조회 후 자연히 정리된다.
  const mobile = useBelowSm()
  const rowIds = rows.map((r) => r.id)
  const {
    selectedIds,
    selectedInView,
    allSelected,
    toggleAt,
    toggleAll,
    clearSelection,
    removeFromSelection,
    checkboxShiftProps,
  } = useShiftSelect(rowIds)
  // 삭제 대상 — 개별=[id], 일괄=선택분. null이면 다이얼로그 닫힘.
  const [deleteTarget, setDeleteTarget] = useState<string[] | null>(null)
  const [deleting, setDeleting] = useState(false)
  const runBulkClassify = async (categoryId: string) => {
    await onBulkClassify(selectedInView, categoryId)
    clearSelection()
  }
  const runBulkDelete = async () => {
    if (!deleteTarget || deleting) return
    setDeleting(true)
    try {
      await onBulkDelete(deleteTarget)
      removeFromSelection(deleteTarget)
      setDeleteTarget(null)
    } finally {
      setDeleting(false)
    }
  }
  const runBulkLinkLiability = async (liabilityId: string | null) => {
    await onBulkLinkLiability(selectedInView, liabilityId)
    clearSelection()
  }
  const runBulkExclude = async (excludeFromAnalysis: boolean) => {
    await onBulkExclude(selectedInView, excludeFromAnalysis)
    clearSelection()
  }
  const handleUnlinkLiability = async (txnId: string) => {
    await onBulkLinkLiability([txnId], null)
  }

  // 부채 목록 — 연결 드롭다운용 (첫 렌더 시 로드)
  const [liabilities, setLiabilities] = useState<{ id: string; name: string }[]>([])
  const [liabilitiesLoaded, setLiabilitiesLoaded] = useState(false)

  async function loadLiabilities() {
    if (liabilitiesLoaded) return
    try {
      const res = await fetch('/api/finance/liabilities')
      if (!res.ok) return
      const data = (await res.json()) as { liabilities: { id: string; name: string }[] }
      setLiabilities(data.liabilities ?? [])
    } catch {
      // 조용히 실패
    } finally {
      setLiabilitiesLoaded(true)
    }
  }

  const renderedRows = rows.map((txn, index) => (
    <TransactionRow
      key={txn.id}
      mobile={mobile}
      txn={txn}
      selected={selectedIds.has(txn.id)}
      onToggleSelect={(checked) => toggleAt(index, checked)}
      checkboxShiftProps={checkboxShiftProps}
      leafTargets={leafTargets}
      categoryTree={categoryTree}
      reloadCategories={reloadCategories}
      onClassify={onClassify}
      onMemoSave={onMemoSave}
      onUnlinkLiability={handleUnlinkLiability}
      onToggleExclude={(v) => void onBulkExclude([txn.id], v)}
      onDeleteRequest={() => setDeleteTarget([txn.id])}
    />
  ))

  return (
    <div className="space-y-3">
      {/* 필터 바 — 각 컨트롤 앞에 필드 라벨을 붙여 무엇을 거르는지 명시 */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Input
          value={filterQ}
          onChange={(e) => onFilterQChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSearch()
          }}
          placeholder="적요 · 가맹점 · 메모 검색"
          className="h-8 max-w-52 text-xs max-sm:min-h-11 max-sm:w-full max-sm:max-w-none"
        />
        <div className="flex items-center gap-1.5 max-sm:w-full max-sm:flex-wrap">
          <span className="text-xs text-muted-foreground max-sm:shrink-0">기간</span>
          <Input
            type="date"
            value={dateFrom}
            onChange={(e) => onDateFromChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSearch()
            }}
            className="h-8 w-36 text-xs max-sm:h-11 max-sm:min-w-0 max-sm:flex-1"
            aria-label="시작일"
          />
          <span className="text-xs text-muted-foreground">~</span>
          <Input
            type="date"
            value={dateTo}
            onChange={(e) => onDateToChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSearch()
            }}
            className="h-8 w-36 text-xs max-sm:h-11 max-sm:min-w-0 max-sm:flex-1"
            aria-label="종료일"
          />
          {(dateFrom || dateTo) && (
            <Button
              size="icon"
              variant="ghost"
              onClick={onClearDates}
              className="h-8 w-8 shrink-0 text-muted-foreground max-sm:size-11"
              aria-label="기간 필터 해제"
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
        {accounts.length > 0 && (
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">계좌</span>
            <Select
              value={filterAccountId || 'all'}
              onValueChange={(v) => onFilterAccountIdChange(v === 'all' ? '' : v)}
            >
              <SelectTrigger className="h-8 w-52 text-xs max-sm:data-[size=default]:h-11">
                <SelectValue placeholder="전체 계좌" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">전체 계좌</SelectItem>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id} className="text-xs">
                    <span className="flex items-center gap-1.5">
                      {[a.institution, a.name].filter(Boolean).join(' ')}
                      {a.accountNumber && (
                        <span className="text-muted-foreground">· {a.accountNumber}</span>
                      )}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">계정과목</span>
          <CategoryMultiCombobox
            options={filterCatOptions}
            value={filterCategoryIds}
            onChange={onFilterCategoryIdsChange}
            onClose={onCategoryFilterClose}
            groupByType
            defaultType="EXPENSE"
            placeholder="전체 계정과목"
            searchPlaceholder="계정과목 검색..."
            triggerClassName="h-8 w-44 text-xs max-sm:h-11"
          />
          {filterCategoryIds.length > 0 && (
            <Button
              size="icon"
              variant="ghost"
              onClick={onClearCategories}
              className="h-8 w-8 shrink-0 text-muted-foreground max-sm:size-11"
              aria-label="계정과목 필터 해제"
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">방향</span>
          <Select
            value={filterDirection}
            onValueChange={(v) => onFilterDirectionChange(v as 'all' | 'IN' | 'OUT')}
          >
            <SelectTrigger className="h-8 w-24 text-xs max-sm:data-[size=default]:h-11">
              <SelectValue placeholder="전체" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체</SelectItem>
              <SelectItem value="IN">수입</SelectItem>
              <SelectItem value="OUT">지출</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {/* 분석 제외 범위 — 개인·외부계약 등 분석 제외로 지정한 거래 필터. 합계는 기본으로 분석 제외를 뺀다. */}
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">분석</span>
          <Select
            value={filterScope}
            onValueChange={(v) => onScopeChange(v as 'all' | 'included' | 'excluded')}
          >
            <SelectTrigger className="h-8 w-28 text-xs max-sm:data-[size=default]:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">전체</SelectItem>
              <SelectItem value="included">분석 대상</SelectItem>
              <SelectItem value="excluded">분석 제외</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {/* 이체 제외 — 계좌 간 이체 거래를 결과에서 뺀다(현금흐름 딥링크가 자동 체크). 변경 즉시 재조회. */}
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground max-sm:min-h-11">
          <Checkbox
            checked={filterExcludeTransfer}
            onCheckedChange={(v) => onToggleExcludeTransfer(v === true)}
            aria-label="이체 제외"
          />
          이체 제외
        </label>
        <Button
          size="sm"
          variant="outline"
          onClick={onSearch}
          className="h-8 max-sm:h-11 max-sm:px-4"
        >
          검색
        </Button>

        {/* 합계 요약 */}
        <div className="ml-auto flex items-center gap-3 text-xs max-sm:w-full max-sm:flex-wrap">
          <span className="flex items-center gap-1 text-muted-foreground">
            총 {total.toLocaleString('ko-KR')}건
            <InfoHint content="분석 제외로 지정한 거래와 이체는 합계에서 빠집니다. 「분석: 분석 제외」를 고르면 분석 제외 거래 합계를 봅니다." />
          </span>
          {sumsIncludeExcluded && (
            <span className="inline-flex items-center gap-0.5 rounded-full border border-border bg-muted px-1.5 py-0 text-[10px] text-muted-foreground">
              분석 제외 포함 합계
              <button
                type="button"
                onClick={onClearSumsIncludeExcluded}
                aria-label="분석 제외 포함 해제"
                className="ml-0.5 rounded-full hover:bg-background"
              >
                <X className="size-2.5" />
              </button>
            </span>
          )}
          <span className="text-emerald-700 dark:text-emerald-400">
            수입 {formatWon(summary.incomeTotal)}
          </span>
          <span className="text-red-600 dark:text-red-400">
            지출 {formatWon(summary.expenseTotal)}
          </span>
          <span
            className={`font-medium ${
              summary.net >= 0
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-red-600 dark:text-red-400'
            }`}
          >
            순 {formatWon(summary.net)}
          </span>
        </div>
      </div>

      {/* 테이블 */}
      {loading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">불러오는 중...</p>
      ) : rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">거래 내역이 없습니다</p>
      ) : mobile ? (
        <div
          className={
            selectedInView.length > 0 ? 'space-y-3 pb-[calc(40vh+7rem)]' : 'space-y-3 pb-24'
          }
        >
          <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2 text-xs">
            <Checkbox
              checked={selectedInView.length > 0 && !allSelected ? 'indeterminate' : allSelected}
              onCheckedChange={toggleAll}
              aria-label="전체 선택"
            />
            전체 선택
          </label>
          <MobileTransactionSort sort={sort} onSort={onSort} />
          {renderedRows}
        </div>
      ) : (
        <div className="rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow className="text-xs">
                <TableHead className="w-9">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={toggleAll}
                    aria-label="전체 선택"
                  />
                </TableHead>
                <SortHeader
                  label="날짜"
                  field="txnDate"
                  sort={sort}
                  onSort={onSort}
                  className="w-24"
                />
                <SortHeader
                  label="출처"
                  field="account"
                  sort={sort}
                  onSort={onSort}
                  className="w-28"
                />
                <SortHeader label="적요" field="description" sort={sort} onSort={onSort} />
                <SortHeader
                  label="금액"
                  field="amount"
                  sort={sort}
                  onSort={onSort}
                  className="w-28"
                  align="right"
                />
                <SortHeader
                  label="거래후잔액"
                  field="balanceAfter"
                  sort={sort}
                  onSort={onSort}
                  className="w-28"
                  align="right"
                />
                <SortHeader
                  label="계정과목"
                  field="category"
                  sort={sort}
                  onSort={onSort}
                  className="w-44"
                />
                <SortHeader
                  label="상태"
                  field="classStatus"
                  sort={sort}
                  onSort={onSort}
                  className="w-24"
                />
                <TableHead className="w-16 text-center">분석 제외</TableHead>
                <TableHead className="w-40">메모</TableHead>
                <TableHead className="w-9" />
              </TableRow>
            </TableHeader>
            <TableBody>{renderedRows}</TableBody>
          </Table>
        </div>
      )}

      {/* 더 보기 — 로드된 행 수 < 전체 건수일 때 */}
      {rows.length > 0 && rows.length < total && (
        <div className="flex items-center justify-center gap-3 py-2 text-xs text-muted-foreground">
          <span>
            전체 {total.toLocaleString('ko-KR')}건 중 {rows.length.toLocaleString('ko-KR')}건 표시
            중
          </span>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={onLoadMore}
            disabled={loadingMore}
          >
            {loadingMore ? '불러오는 중...' : '더 보기'}
          </Button>
        </div>
      )}

      {/* 다중 선택 일괄 처리 바 — 계정과목 분류 / 부채 연결 / 삭제 */}
      <TransactionsBulkBar
        mobile={mobile}
        selectedCount={selectedInView.length}
        leafTargets={leafTargets}
        refundType={uniformRefundType(rows, selectedIds)}
        liabilities={liabilities}
        onClassify={runBulkClassify}
        onLinkLiability={runBulkLinkLiability}
        onExclude={runBulkExclude}
        onLoadLiabilities={loadLiabilities}
        onDeleteRequest={() => setDeleteTarget(selectedInView)}
        onClear={clearSelection}
      />

      {/* 삭제 확인 — 되돌릴 수 없음 */}
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>거래 삭제</DialogTitle>
            <DialogDescription>
              선택한 <strong>{deleteTarget?.length ?? 0}건</strong>의 확정 거래를 삭제합니다. 되돌릴
              수 없으며, 영향 계좌의 월말 잔고가 다시 계산됩니다.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              취소
            </Button>
            <Button variant="destructive" onClick={() => void runBulkDelete()} disabled={deleting}>
              {deleting ? '삭제 중...' : `${deleteTarget?.length ?? 0}건 삭제`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ─── 전체 거래 다중 선택 일괄 처리 바 ──────────────────────────────────────────

function TransactionsBulkBar({
  selectedCount,
  mobile,
  leafTargets,
  refundType,
  liabilities,
  onClassify,
  onLinkLiability,
  onExclude,
  onLoadLiabilities,
  onDeleteRequest,
  onClear,
}: {
  selectedCount: number
  mobile: boolean
  leafTargets: ComboOption[]
  refundType: FinCategoryType | null
  liabilities: { id: string; name: string }[]
  onClassify: (categoryId: string) => Promise<void>
  onLinkLiability: (liabilityId: string | null) => Promise<void>
  onExclude: (excludeFromAnalysis: boolean) => Promise<void>
  onLoadLiabilities: () => Promise<void>
  onDeleteRequest: () => void
  onClear: () => void
}) {
  const [busy, setBusy] = useState(false)
  // 상환 연결 Select는 "액션 트리거"라 선택 후 플레이스홀더로 복귀해야 함.
  // Radix SelectItem이 빈 문자열 value를 허용하지 않으므로 센티넬 사용.
  const LINK_PLACEHOLDER = '__lp__'
  const [linkSelectVal, setLinkSelectVal] = useState(LINK_PLACEHOLDER)
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  return (
    <FloatingActionBar
      className="max-sm:max-h-[40vh] max-sm:max-w-full max-sm:overflow-y-auto max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      open={selectedCount > 0}
      onClear={onClear}
      clearDisabled={busy}
      actions={
        <>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-background/70">계정과목</span>
            <CategoryCombobox
              touchFriendly={mobile}
              options={leafTargets}
              value={null}
              onChange={(id) => void run(() => onClassify(id))}
              placeholder="일괄 분류"
              triggerClassName="h-8 w-44 border-background/20 bg-background/10 text-xs text-background"
              disabled={busy}
              groupByType
              defaultType={refundType === 'INCOME' ? 'EXPENSE' : 'INCOME'}
              refundType={refundType}
            />
          </div>
          {/* 부채 상환 연결 */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-background/70">상환 연결</span>
            <Select
              value={linkSelectVal}
              onValueChange={(v) => {
                if (!v || v === LINK_PLACEHOLDER) return
                setLinkSelectVal(LINK_PLACEHOLDER) // 선택 후 플레이스홀더로 복귀
                void run(() => onLinkLiability(v === '__unlink__' ? null : v))
              }}
              onOpenChange={(open) => {
                if (open) void onLoadLiabilities()
              }}
            >
              <SelectTrigger
                className="h-8 w-40 border-background/20 bg-background/10 text-xs text-background"
                disabled={busy}
              >
                <SelectValue placeholder="부채 선택" />
              </SelectTrigger>
              <SelectContent>
                {liabilities.length === 0 ? (
                  <SelectItem value="__empty__" disabled>
                    등록된 부채 없음
                  </SelectItem>
                ) : (
                  liabilities.map((lb) => (
                    <SelectItem key={lb.id} value={lb.id} className="text-xs max-sm:min-h-11">
                      {lb.name}
                    </SelectItem>
                  ))
                )}
                <SelectItem
                  value="__unlink__"
                  className="text-xs text-muted-foreground max-sm:min-h-11"
                >
                  연결 해제
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 px-2.5 text-xs text-background hover:bg-background/10"
            onClick={() => void run(() => onExclude(true))}
            disabled={busy}
          >
            분석 제외 지정
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 px-2.5 text-xs text-background/70 hover:bg-background/10"
            onClick={() => void run(() => onExclude(false))}
            disabled={busy}
          >
            분석 제외 해제
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 gap-1 px-2.5 text-xs text-red-300 hover:bg-red-500/20 hover:text-red-200"
            onClick={onDeleteRequest}
            disabled={busy}
          >
            <Trash2 className="size-3.5" />
            삭제
          </Button>
        </>
      }
    >
      <span className="text-sm font-semibold">{selectedCount}개 선택됨</span>
    </FloatingActionBar>
  )
}

// ─── 확정 거래 행 ─────────────────────────────────────────────────────────────

function TransactionRow({
  txn,
  mobile,
  selected,
  onToggleSelect,
  checkboxShiftProps,
  leafTargets,
  categoryTree,
  reloadCategories,
  onClassify,
  onMemoSave,
  onUnlinkLiability,
  onToggleExclude,
  onDeleteRequest,
}: {
  mobile: boolean
  txn: Transaction
  selected: boolean
  onToggleSelect: (checked: boolean) => void
  checkboxShiftProps: ReturnType<typeof useShiftSelect>['checkboxShiftProps']
  leafTargets: ComboOption[]
  categoryTree: CategoryNode[]
  reloadCategories: () => Promise<void>
  onClassify: (txnId: string, categoryId: string) => void
  onMemoSave: (txnId: string, memo: string | null) => Promise<void>
  onUnlinkLiability: (txnId: string) => Promise<void>
  onToggleExclude: (excludeFromAnalysis: boolean) => void
  onDeleteRequest: () => void
}) {
  const statusBadge = classStatusBadge(txn.classStatus)

  const classification = (
    <div className="flex items-center gap-1.5">
      <CategorySelect
        value={txn.categoryId}
        options={leafTargets}
        categoryTree={categoryTree}
        reloadCategories={reloadCategories}
        onSelect={(categoryId) => onClassify(txn.id, categoryId)}
        direction={txn.direction}
        mobile={mobile}
      />
      {txn.matchedRuleId && txn.category && (
        <span className="shrink-0 text-[10px] whitespace-nowrap text-muted-foreground">규칙</span>
      )}
    </div>
  )
  const memoField = (
    <MemoCell
      key={txn.memo ?? ''}
      saving={txn.memoSaving}
      memo={txn.memo}
      onSave={(m) => onMemoSave(txn.id, m)}
      mobile={mobile}
    />
  )

  if (mobile) {
    return (
      <MobileTransactionCard
        label={finTxnLabel(txn)}
        selected={selected}
        selection={
          <label
            className="flex size-11 shrink-0 cursor-pointer items-center justify-center"
            aria-label="행 선택"
          >
            <Checkbox
              checked={selected}
              onCheckedChange={(v) => onToggleSelect(v === true)}
              {...checkboxShiftProps}
              aria-label="행 선택"
            />
          </label>
        }
        amount={
          <span
            className={
              txn.direction === 'OUT'
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }
          >
            {txn.direction === 'OUT' ? '-' : '+'}
            {formatWon(txn.amount)}
          </span>
        }
        details={
          <>
            <span className="font-mono">{ymdOf(txn.txnDate)}</span>
            <span>
              {accountKindLabel(txn.account.kind)} · {txn.account.name}
            </span>
            <span className="w-full">
              거래후잔액{' '}
              <span className="font-mono tabular-nums">
                {txn.balanceAfter != null ? formatWon(txn.balanceAfter) : '—'}
              </span>
            </span>
            {txn.liability && (
              <span className="w-full text-red-700 dark:text-red-400">
                상환→{txn.liability.name}
              </span>
            )}
          </>
        }
        status={
          <Badge variant="outline" className={`text-xs ${statusBadge.className}`}>
            {statusBadge.label}
          </Badge>
        }
        classification={classification}
        memo={memoField}
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <Checkbox
                checked={txn.excludeFromAnalysis}
                onCheckedChange={(v) => onToggleExclude(v === true)}
                aria-label="분석 제외"
              />
              분석 제외
            </label>
          </div>
        }
        onDelete={onDeleteRequest}
        deleteLabel="거래 삭제"
        onUnlinkLiability={txn.liability ? () => void onUnlinkLiability(txn.id) : undefined}
      />
    )
  }

  return (
    <TableRow data-state={selected ? 'selected' : undefined}>
      {/* 선택 — shift+클릭 연속 선택 */}
      <TableCell className="select-none">
        <Checkbox
          checked={selected}
          onCheckedChange={(v) => onToggleSelect(v === true)}
          {...checkboxShiftProps}
          aria-label="행 선택"
        />
      </TableCell>

      {/* 날짜 */}
      <TableCell className="font-mono text-xs">{ymdOf(txn.txnDate)}</TableCell>

      {/* 출처 */}
      <TableCell>
        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs">
          <span className="text-muted-foreground">{accountKindLabel(txn.account.kind)}</span>
          <span className="font-medium">{txn.account.name}</span>
        </span>
      </TableCell>

      {/* 적요 + 부채 연결 배지 */}
      <TableCell>
        <span className="block max-w-[280px] truncate text-xs" title={finTxnLabel(txn)}>
          {finTxnLabel(txn)}
        </span>
        {txn.liability && (
          <span className="mt-0.5 inline-flex items-center gap-0.5 rounded-full border border-red-200 bg-red-50 px-1.5 py-0 text-[10px] text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
            상환→{txn.liability.name}
            <button
              type="button"
              onClick={() => void onUnlinkLiability(txn.id)}
              aria-label="부채 연결 해제"
              className="ml-0.5 rounded-full hover:bg-red-100 dark:hover:bg-red-900"
            >
              <X className="size-2.5" />
            </button>
          </span>
        )}
      </TableCell>

      {/* 금액 */}
      <TableCell className="text-right">
        <span
          className={`font-mono text-xs font-medium ${
            txn.direction === 'OUT'
              ? 'text-red-600 dark:text-red-400'
              : 'text-emerald-700 dark:text-emerald-400'
          }`}
        >
          {txn.direction === 'OUT' ? '-' : '+'}
          {formatWon(txn.amount)}
        </span>
      </TableCell>

      {/* 거래후잔액 (은행 임포트만 존재, 없으면 —) */}
      <TableCell className="text-right font-mono text-xs text-muted-foreground">
        {txn.balanceAfter != null ? formatWon(txn.balanceAfter) : '—'}
      </TableCell>

      {/* 계정과목 inline Select (+ 계정과목 추가 팝업) */}
      <TableCell>{classification}</TableCell>

      {/* 상태 배지 */}
      <TableCell>
        <Badge variant="outline" className={`text-xs ${statusBadge.className}`}>
          {statusBadge.label}
        </Badge>
      </TableCell>

      {/* 분석 제외 — 클릭 즉시 저장 */}
      <TableCell className="text-center">
        <Checkbox
          checked={txn.excludeFromAnalysis}
          onCheckedChange={(v) => onToggleExclude(v === true)}
          aria-label="분석 제외"
        />
      </TableCell>

      {/* 메모 */}
      <TableCell>{memoField}</TableCell>

      {/* 삭제 */}
      <TableCell>
        <Button
          size="icon"
          variant="ghost"
          onClick={onDeleteRequest}
          className="h-7 w-7 text-muted-foreground hover:text-destructive"
          aria-label="거래 삭제"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </TableCell>
    </TableRow>
  )
}

// ─── 분류 확인 팝업 (스테이징 전용) ─────────────────────────────────────────────

/**
 * 계정과목 선택 직후 확인 팝업. 규칙 저장 체크(기본 on — 동일 적요 자동 분류·메모 포함)와
 * 메모 입력(행 기존 메모 prefill)을 받아 적용한다. 체크 해제 시 규칙 미학습, 분류+메모만 반영.
 * key로 rowId:categoryId를 받아 열 때마다 상태가 초기화된다.
 */
function ClassifyConfirmDialog({
  categoryLabel,
  categoryId,
  noticeParams,
  initialMemo,
  saving,
  onCancel,
  onApply,
}: {
  categoryLabel: string
  categoryId: string
  noticeParams: Omit<RuleNoticeParams, 'categoryId'> | null
  initialMemo: string | null
  saving: boolean
  onCancel: () => void
  onApply: (learn: boolean, memo: string) => void
}) {
  // 규칙 저장은 명시적 선택만(기본 해제) — 일회성 분류가 규칙으로 굳어 다음 업로드를 오분류하지 않게.
  const [learn, setLearn] = useState(false)
  const [memoDraft, setMemoDraft] = useState(initialMemo ?? '')
  // 규칙 저장을 켰을 때만 기존 규칙과 부딪히는지 조회(덮어쓰기·우선 적용 경고).
  const notice = useRuleNotice(learn && noticeParams ? { ...noticeParams, categoryId } : null)

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>계정과목 분류</DialogTitle>
          <DialogDescription>
            이 거래를 <strong>{categoryLabel}</strong>(으)로 분류합니다.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className="flex items-start gap-2 text-sm">
            <Checkbox
              checked={learn}
              onCheckedChange={(v) => setLearn(v === true)}
              className="mt-0.5"
            />
            <span>
              이 분류를 규칙으로 저장
              <span className="block text-xs text-muted-foreground">
                이 계좌의 동일 적요는 다음 업로드부터 자동 분류되고, 메모도 함께 적용됩니다
              </span>
              {learn && notice && (
                <span className="mt-1 block text-xs text-amber-700 dark:text-amber-400">
                  {ruleNoticeText(notice, categoryLabel)}
                </span>
              )}
            </span>
          </label>
          <div className="space-y-1">
            <Label className="text-xs">메모</Label>
            <Textarea
              value={memoDraft}
              onChange={(e) => setMemoDraft(e.target.value)}
              maxLength={MEMO_MAX}
              rows={2}
              placeholder="메모 입력 (선택)"
              className="text-xs"
            />
            <p className="text-right text-[10px] text-muted-foreground">
              {memoDraft.length}/{MEMO_MAX}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={saving}>
            취소
          </Button>
          <Button onClick={() => onApply(learn, memoDraft)} disabled={saving}>
            {saving ? '저장 중...' : '적용'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── 메모 셀 (스테이징·확정 공용) ───────────────────────────────────────────────

/**
 * 인라인 메모 입력 셀. 항상 소형 input을 표시하고 blur/Enter 시 변경분만 저장한다.
 * trim 후 빈 문자열이면 삭제(null). 스테이징 메모는 저장 처리 시 확정 거래로 이관된다.
 */
function MemoCell({
  memo,
  saving,
  onSave,
  mobile = false,
}: {
  saving?: boolean
  mobile?: boolean
  memo: string | null
  onSave: (memo: string | null) => Promise<void>
}) {
  const [draft, setDraft] = useState(memo ?? '')

  const commit = async () => {
    const value = draft.trim() === '' ? null : draft.trim()
    if (value === memo) return // 변경분만 저장

    try {
      await onSave(value)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '메모 저장 실패')
      setDraft(memo ?? '')
    }
  }

  return (
    <Input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      maxLength={MEMO_MAX}
      disabled={saving}
      placeholder="메모"
      aria-label="메모"
      title={memo ?? undefined}
      className={mobile ? 'h-11 w-full min-w-0 text-sm' : 'h-7 w-[150px] text-xs'}
    />
  )
}

// ─── 계정과목 선택 + 인라인 추가 ────────────────────────────────────────────────

/**
 * 계정과목 검색형 선택기(콤보박스). 드롭다운 하단에 '+ 계정과목 추가'가 있고, 계정과목이 하나도
 * 없으면 재로드(자가복구) 버튼만 노출한다. 추가 성공 시 계정과목을 재로드하고 해당 거래에 즉시 매칭.
 */
function CategorySelect({
  value,
  options,
  categoryTree,
  reloadCategories,
  onSelect,
  direction,
  mobile = false,
}: {
  mobile?: boolean
  value: string | null
  options: ComboOption[]
  categoryTree: CategoryNode[]
  reloadCategories: () => Promise<void>
  onSelect: (categoryId: string) => void
  /** 금액 방향 — 드롭다운 기본 탭(IN→수익, OUT→비용)을 정해 빠르게 찾게 한다. */
  direction: 'IN' | 'OUT'
}) {
  const [dialogOpen, setDialogOpen] = useState(false)

  // 추가된 계정과목을 재로드 후 이 거래에 즉시 매칭
  const handleCreated = async (category: { id: string }) => {
    await reloadCategories()
    onSelect(category.id)
  }

  // 빈 상태(계정과목 없음) — 새 계정과목은 상위 그룹(수익/비용/이체)이 있어야 추가 가능하므로,
  // 여기선 추가 팝업 대신 재로드로 표준 계정과목(K-IFRS)을 자가복구한다. 복구 후 콤보박스의
  // '+ 계정과목 추가'로 사용자 계정과목을 더할 수 있다. 복구 실패 시 loadCategories가 토스트로 알림.
  if (options.length === 0) {
    return (
      <Button
        variant="outline"
        size="sm"
        className={mobile ? 'min-h-11 w-full gap-1 text-xs' : 'h-7 gap-1 text-xs'}
        onClick={() => void reloadCategories()}
      >
        <Plus className="size-3.5" />
        계정과목 불러오기
      </Button>
    )
  }

  return (
    <>
      <CategoryCombobox
        options={options}
        value={value}
        onChange={onSelect}
        triggerClassName={mobile ? 'min-h-11 w-full min-w-0 text-xs' : 'h-7 w-44 text-xs'}
        touchFriendly={mobile}
        onAddNew={() => setDialogOpen(true)}
        groupByType
        defaultType={direction === 'IN' ? 'INCOME' : 'EXPENSE'}
        refundType={direction === 'IN' ? 'EXPENSE' : 'INCOME'}
      />
      <AddCategoryDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        categoryTree={categoryTree}
        onCreated={handleCreated}
      />
    </>
  )
}

// ─── 계정 추천(미분류 거래): 룰(키워드) 자동 표시 + AI 별도 버튼 ─────────────────

type SuggestSource = 'rule' | 'ai'
type SuggestionData = { categoryId: string; categoryName: string; reason: string }

/**
 * 미분류 거래에 계정 항목 추천.
 *  - 룰(키워드) 추천: 서버가 스테이징 GET에서 배치 계산(`ruleSuggestion`) → **버튼 없이 자동 표시**.
 *  - [AI 추천]: Gemini. 룰로 못 잡거나(없음) 다르게 보고 싶을 때 명시적으로 누른다(AI가 룰 표시를 덮음).
 * 수락(적용)하면 onApply로 기존 분류 경로(PATCH + 동일 적요 자동적용 + 규칙 학습)를 그대로 탄다.
 */
function SuggestCell({
  rowId,
  mobile = false,
  ruleSuggestion,
  onApply,
}: {
  mobile?: boolean
  rowId: string
  ruleSuggestion: SuggestionData | null
  onApply: (categoryId: string) => void
}) {
  const [aiSuggestion, setAiSuggestion] = useState<SuggestionData | null>(null)
  const [aiLoading, setAiLoading] = useState(false)

  // AI가 있으면 AI 우선, 없으면 룰 자동 표시. (AI 칩의 ✕는 setAiSuggestion(null)로 룰/버튼 복귀)
  const active: (SuggestionData & { source: SuggestSource }) | null = aiSuggestion
    ? { source: 'ai', ...aiSuggestion }
    : ruleSuggestion
      ? { source: 'rule', ...ruleSuggestion }
      : null

  const fetchAi = async () => {
    setAiLoading(true)
    try {
      const res = await fetch(`/api/finance/staging/${rowId}/suggest`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message ?? 'AI 추천 실패')
      if (data?.suggestion) setAiSuggestion(data.suggestion)
      else toast('AI가 추천할 항목을 찾지 못했어요')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'AI 추천을 사용할 수 없습니다')
    } finally {
      setAiLoading(false)
    }
  }

  if (active) {
    const isAi = active.source === 'ai'
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-1" title={active.reason}>
        {isAi ? (
          <Sparkles className="size-3 shrink-0 text-violet-500" />
        ) : (
          <Tag className="size-3 shrink-0 text-sky-500" />
        )}
        <span
          className={
            mobile
              ? 'min-w-0 flex-1 text-xs break-words text-muted-foreground'
              : 'max-w-[88px] truncate text-[11px] text-muted-foreground'
          }
        >
          {active.categoryName}
        </span>
        <Button
          size="xs"
          variant="outline"
          className={mobile ? 'min-h-11 min-w-11 px-3 text-xs' : 'h-5 px-1.5 text-[10px]'}
          onClick={() => onApply(active.categoryId)}
        >
          적용
        </Button>
        {!isAi && (
          <button
            type="button"
            onClick={() => void fetchAi()}
            disabled={aiLoading}
            title="AI로 다시 추천"
            className={`${mobile ? 'min-h-11 min-w-11 justify-center' : ''} flex items-center gap-0.5 text-[10px] text-violet-600 hover:underline disabled:opacity-50 dark:text-violet-400`}
          >
            <Sparkles className="size-3" />
            {aiLoading ? '…' : 'AI'}
          </button>
        )}
        {/* AI 추천 칩만 닫기 노출 — AI 결과를 취소하고 룰 추천/‘AI 추천’ 버튼으로 복귀. */}
        {isAi && (
          <button
            type="button"
            className={`${mobile ? 'min-h-11 min-w-11' : ''} text-[10px] text-muted-foreground hover:text-foreground`}
            onClick={() => setAiSuggestion(null)}
            aria-label="AI 추천 취소"
          >
            ✕
          </button>
        )}
      </div>
    )
  }

  return (
    <button
      type="button"
      onClick={() => void fetchAi()}
      disabled={aiLoading}
      className={`${mobile ? 'min-h-11 min-w-11' : ''} flex w-fit items-center gap-1 text-[11px] text-violet-600 hover:underline disabled:opacity-50 dark:text-violet-400`}
    >
      <Sparkles className="size-3" />
      {aiLoading ? 'AI 추천 중...' : 'AI 추천'}
    </button>
  )
}
