'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent } from '@/components/ui/card'
import {
  kstDateKey,
  type CampaignNegativeKeywords,
  type NegativeKeywordCandidatesResponse,
} from '@/lib/coupang-ads/negative-keyword-rules'
import { CampaignCard } from './campaign-card'

const API_ACTION = '/api/coupang-ads/negative-keywords'
const won = (n: number) => `${n.toLocaleString('ko-KR')}원`

type Action = 'remove' | 'undo' | 'dismiss' | 'undismiss' | 'relevant' | 'unrelevant'

/** POST 공통 — 실패하면 서버 error 메시지로 throw */
async function postAction(
  action: Action,
  campaignId: string,
  keywords: string[],
  removedAt?: string
): Promise<{ count?: number; removedAt?: string }> {
  const res = await fetch(API_ACTION, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, campaignId, keywords, removedAt }),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.message ?? '요청에 실패했습니다')
  return json
}

export function NegativeKeywordsView() {
  const [data, setData] = useState<NegativeKeywordCandidatesResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // 한 번에 한 캠페인만 선택
  const [selection, setSelection] = useState<{ campaignId: string; keywords: string[] } | null>(
    null
  )
  const [busy, setBusy] = useState(false)
  // 상태 갱신 전 더블클릭으로 remove 가 두 번 나가지 않게 동기 잠금
  const removingRef = useRef(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/coupang-ads/negative-keyword-candidates')
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.message ?? '불러오지 못했습니다')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : '불러오지 못했습니다')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  /** 캠페인 카드의 후보 목록·제거 수를 로컬에서 갱신 */
  const patchCampaign = (
    campaignId: string,
    fn: (c: CampaignNegativeKeywords) => CampaignNegativeKeywords
  ) =>
    setData((d) =>
      d ? { ...d, campaigns: d.campaigns.map((c) => (c.campaignId === campaignId ? fn(c) : c)) } : d
    )

  const toggle = (campaignId: string, keywords: string[], checked: boolean) =>
    setSelection((prev) => {
      const base = prev?.campaignId === campaignId ? prev.keywords : []
      const next = checked
        ? [...new Set([...base, ...keywords])]
        : base.filter((k) => !keywords.includes(k))
      return next.length ? { campaignId, keywords: next } : null
    })

  const clearSelection = () => setSelection(null)

  const handleDismiss = async (c: CampaignNegativeKeywords, keywords: string[]) => {
    setBusy(true)
    try {
      await postAction('dismiss', c.campaignId, keywords)
      setSelection(null)
      await load()
      toast.success(`${c.campaignName} — ${keywords.length}개를 30일 동안 숨겼습니다`, {
        action: {
          label: '되돌리기',
          onClick: () =>
            postAction('undismiss', c.campaignId, keywords).then(load, (e) =>
              toast.error(e.message)
            ),
        },
      })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '처리하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  /** 「관련 있음」 — 관련성 검토 목록에서만 90일 숨김 */
  const handleRelevant = async (c: CampaignNegativeKeywords, keywords: string[]) => {
    setBusy(true)
    try {
      await postAction('relevant', c.campaignId, keywords)
      setSelection(null)
      patchCampaign(c.campaignId, (x) => ({
        ...x,
        review: x.review.filter((k) => !keywords.includes(k.keyword)),
      }))
      toast.success(`${c.campaignName} — ${keywords.length}개를 관련 있음으로 표시했습니다`, {
        action: {
          label: '되돌리기',
          onClick: () =>
            postAction('unrelevant', c.campaignId, keywords).then(load, (e) =>
              toast.error(e.message)
            ),
        },
      })
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '처리하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  /** 클립보드 복사 → 제거 기록. 성공하면 true */
  const handleRemoveCopy = async (c: CampaignNegativeKeywords, keywords: string[]) => {
    if (removingRef.current) return false
    removingRef.current = true
    // 사용자 제스처 안에서 가장 먼저 복사. 실패하면 제거 기록도 남기지 않는다.
    try {
      await navigator.clipboard.writeText(keywords.join(','))
    } catch {
      toast.error('클립보드에 복사하지 못했습니다. 제거 표시는 하지 않았습니다')
      removingRef.current = false
      return false
    }
    setBusy(true)
    try {
      const { removedAt, count: removed = 0 } = await postAction('remove', c.campaignId, keywords)
      setSelection((prev) => {
        const left = prev?.keywords.filter((k) => !keywords.includes(k)) ?? []
        return prev && left.length ? { ...prev, keywords: left } : null
      })
      patchCampaign(c.campaignId, (x) => ({
        ...x,
        removedCount: x.removedCount + removed,
        candidates: x.candidates.filter((k) => !keywords.includes(k.keyword)),
        termCandidates: x.termCandidates.filter((k) => !keywords.includes(k.keyword)),
        marginLoss: x.marginLoss.filter((k) => !keywords.includes(k.keyword)),
        review: x.review.filter((k) => !keywords.includes(k.keyword)),
      }))
      toast.success(`${c.campaignName} — ${keywords.length}개 제거 표시, 클립보드에 복사됨`, {
        action: {
          label: '되돌리기',
          onClick: () =>
            postAction('undo', c.campaignId, keywords, removedAt)
              .then(({ count }) => {
                if ((count ?? 0) < removed) {
                  toast.info('일부는 다른 사람이 다시 제거해 되돌리지 않았습니다')
                }
                return load()
              })
              .catch((e) => toast.error(e.message)),
        },
      })
      return true
    } catch {
      toast.error('복사는 됐지만 제거 기록에 실패했습니다. 다시 눌러 주세요')
      return false
    } finally {
      setBusy(false)
      removingRef.current = false
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (error || !data) {
    return (
      <Alert variant="destructive">
        <AlertTriangle />
        <AlertTitle>제외 키워드를 불러오지 못했습니다</AlertTitle>
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    )
  }

  const { rules: r, period } = data
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">제외 키워드</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          최근 {r.WINDOW_DAYS}일({period.start} ~ {period.end}) 광고비{' '}
          {(r.MIN_AD_COST / 10_000).toLocaleString('ko-KR')}만 원 이상 · 클릭 {r.MIN_CLICKS}회 이상
          · 주문 0 · {r.PROTECT_DAYS}일 주문 없음 — 최근 14일 주문은 확정 전
        </p>
      </div>

      {data.spendingAfterRemoval.length > 0 && (
        <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          <AlertTriangle />
          <AlertTitle>제거했는데 지출 중 {data.spendingAfterRemoval.length}개</AlertTitle>
          <AlertDescription className="text-amber-800 dark:text-amber-300">
            <p>워크덱에서 제거 표시했지만 광고센터에 등록되지 않았을 수 있습니다.</p>
            <details className="mt-2">
              <summary className="cursor-pointer text-xs underline">목록 펼치기</summary>
              <ul className="mt-2 space-y-1 text-xs">
                {data.spendingAfterRemoval.map((s) => (
                  <li key={`${s.campaignId}-${s.keyword}`}>
                    {s.campaignName} · <b>{s.keyword}</b> · 제거일{' '}
                    {kstDateKey(new Date(s.removedAt))} · 마지막 지출 {s.lastSpendDate} (
                    {won(s.lastSpendAmount)})
                  </li>
                ))}
              </ul>
            </details>
          </AlertDescription>
        </Alert>
      )}

      {data.campaigns.map((c) => (
        <CampaignCard
          key={c.campaignId}
          c={c}
          selected={selection?.campaignId === c.campaignId ? selection.keywords : []}
          busy={busy}
          onToggle={(keywords, checked) => toggle(c.campaignId, keywords, checked)}
          onClearSelection={clearSelection}
          onDismiss={(keywords) => handleDismiss(c, keywords)}
          onRemoveCopy={(keywords) => handleRemoveCopy(c, keywords)}
          onRelevant={(keywords) => handleRelevant(c, keywords)}
          onReload={load}
        />
      ))}

      {data.campaigns.length === 0 && (
        <Card>
          <CardContent className="py-12 text-center">
            <p className="text-sm font-medium">광고 캠페인이 없습니다</p>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
