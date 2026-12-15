'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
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
import { NEGATIVE_KEYWORD_RULES } from '@/lib/coupang-ads/negative-keyword-rules'

interface Suggestion {
  breakevenRoas: number | null
  coverage: number | null
  from: string
  to: string
  holdReason: string | null
  holdMessage?: string | null
}

interface BreakevenState {
  breakevenRoas: number | null
  suggestion: Suggestion | null
}

interface Props {
  campaignId: string
  campaignName?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 저장·비우기·제안 적용 뒤 호출 */
  onSaved?: () => void
}

/** 캠페인 손익분기 ROAS 설정 — 직접 입력 또는 브랜드 운영 마진 제안값 적용 */
export function BreakevenDialog({ campaignId, campaignName, open, onOpenChange, onSaved }: Props) {
  const [state, setState] = useState<BreakevenState | null>(null)
  const [value, setValue] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const { BREAKEVEN_MIN_ROAS: min, BREAKEVEN_MAX_ROAS: max } = NEGATIVE_KEYWORD_RULES

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setLoading(true)
    fetch(`/api/coupang-ads/campaigns/${encodeURIComponent(campaignId)}/breakeven`)
      .then(async (res) => {
        const json = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(json.message ?? '불러오지 못했습니다')
        if (cancelled) return
        setState({ breakevenRoas: json.breakevenRoas ?? null, suggestion: json.suggestion ?? null })
        setValue(json.breakevenRoas != null ? String(json.breakevenRoas) : '')
      })
      .catch(
        (e) => !cancelled && toast.error(e instanceof Error ? e.message : '불러오지 못했습니다')
      )
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [open, campaignId])

  const save = async (breakevenRoas: number | null, source: 'manual' | 'seller-ops' = 'manual') => {
    setSaving(true)
    try {
      const res = await fetch(
        `/api/coupang-ads/campaigns/${encodeURIComponent(campaignId)}/breakeven`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ breakevenRoas, source }),
        }
      )
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.message ?? '저장하지 못했습니다')
      toast.success(
        breakevenRoas === null ? '손익분기 ROAS를 비웠습니다' : '손익분기 ROAS를 저장했습니다'
      )
      onOpenChange(false)
      onSaved?.()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '저장하지 못했습니다')
    } finally {
      setSaving(false)
    }
  }

  const num = Number(value)
  const valid = value.trim() !== '' && Number.isFinite(num) && num >= min && num <= max
  const s = state?.suggestion

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>손익분기 ROAS{campaignName ? ` — ${campaignName}` : ''}</DialogTitle>
          <DialogDescription>
            손익분기 ROAS = 100 ÷ 광고비 빼기 전 마진율. 이보다 낮은 검색어는 팔릴수록 손해예요.
            비우면 마진 손실 판정을 하지 않고, 제외 후보 광고비 하한은 1만 원으로 돌아가요.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="breakeven-roas">손익분기 ROAS (%)</Label>
            <Input
              id="breakeven-roas"
              type="number"
              inputMode="numeric"
              min={min}
              max={max}
              placeholder={`${min}~${max}`}
              value={value}
              disabled={loading}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          {s?.breakevenRoas != null && (
            <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
              <span>
                브랜드 운영 마진 기준 <b>{s.breakevenRoas}%</b> 제안
                <span className="block text-xs text-muted-foreground">
                  기간 {s.from}~{s.to}, 광고비 상품 연결 {Math.round((s.coverage ?? 0) * 100)}%
                </span>
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={() => save(s.breakevenRoas, 'seller-ops')}
              >
                적용
              </Button>
            </div>
          )}
          {s?.holdReason && s.holdMessage && (
            <p className="text-xs text-muted-foreground">{s.holdMessage}</p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            variant="ghost"
            disabled={saving || loading || state?.breakevenRoas == null}
            onClick={() => save(null)}
          >
            비우기
          </Button>
          <Button disabled={saving || loading || !valid} onClick={() => save(num)}>
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
