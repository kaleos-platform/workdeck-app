'use client'

import { useCallback, useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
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
import { NEGATIVE_KEYWORD_RULES } from '@/lib/coupang-ads/negative-keyword-rules'

const API_TERMS = '/api/coupang-ads/negative-keyword-terms'
const won = (n: number) => `${n.toLocaleString('ko-KR')}원`
const { TERM_MIN_LENGTH: MIN, TERM_MAX_LENGTH: MAX } = NEGATIVE_KEYWORD_RULES

interface Preview {
  term: string
  matchedCount: number
  withOrdersCount: number
  keywords: { keyword: string; adCost30: number; orders90: number }[]
}
interface TermItem {
  id?: string
  term: string
}

async function fetchPreview(campaignId: string, term: string): Promise<Preview> {
  const res = await fetch(
    `${API_TERMS}?campaignId=${encodeURIComponent(campaignId)}&preview=${encodeURIComponent(term)}`
  )
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.message ?? '미리보기를 불러오지 못했습니다')
  return json.preview
}

/** 단어 추가 — 409 는 이미 있음으로 안내하고 성공처럼 취급하지 않는다 */
async function addTerm(campaignId: string, term: string): Promise<'added' | 'exists'> {
  const res = await fetch(API_TERMS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ campaignId, term }),
  })
  if (res.status === 409) return 'exists'
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.message ?? '추가하지 못했습니다')
  return 'added'
}

interface DictProps {
  campaignId: string
  campaignName: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 단어가 바뀐 뒤(후보 목록 다시 불러오기) */
  onChanged: () => void
}

/** 캠페인별 제외 단어 사전 — 공백 무시 부분 일치 */
export function TermDictionaryDialog({
  campaignId,
  campaignName,
  open,
  onOpenChange,
  onChanged,
}: DictProps) {
  const [terms, setTerms] = useState<TermItem[]>([])
  const [input, setInput] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)

  const loadTerms = useCallback(async () => {
    try {
      const res = await fetch(`${API_TERMS}?campaignId=${encodeURIComponent(campaignId)}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.message ?? '불러오지 못했습니다')
      setTerms(json.terms ?? [])
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '불러오지 못했습니다')
    }
  }, [campaignId])

  useEffect(() => {
    if (open) loadTerms()
    else {
      setInput('')
      setPreview(null)
    }
  }, [open, loadTerms])

  const trimmed = input.trim()
  const valid = trimmed.length >= MIN && trimmed.length <= MAX

  // 입력 중 400ms 뒤 미리보기
  useEffect(() => {
    if (!open || !valid) {
      setPreview(null)
      return
    }
    let cancelled = false
    const t = setTimeout(() => {
      fetchPreview(campaignId, trimmed).then(
        (p) => !cancelled && setPreview(p),
        () => !cancelled && setPreview(null)
      )
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [open, valid, trimmed, campaignId])

  const add = async () => {
    setBusy(true)
    try {
      const r = await addTerm(campaignId, trimmed)
      toast[r === 'added' ? 'success' : 'info'](
        r === 'added'
          ? `「${trimmed}」를 사전에 추가했습니다`
          : `「${trimmed}」는 이미 사전에 있습니다`
      )
      setInput('')
      await loadTerms()
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '추가하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (t: TermItem) => {
    if (!t.id) return
    setBusy(true)
    try {
      const res = await fetch(
        `${API_TERMS}?campaignId=${encodeURIComponent(campaignId)}&id=${encodeURIComponent(t.id)}`,
        { method: 'DELETE' }
      )
      if (!res.ok)
        throw new Error((await res.json().catch(() => ({}))).message ?? '삭제하지 못했습니다')
      await loadTerms()
      onChanged()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '삭제하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>제외 단어 — {campaignName}</DialogTitle>
          <DialogDescription>
            이 캠페인에서 검색어에 이 단어가 들어 있으면(공백 무시) 광고비와 관계없이 제외 후보로
            올라와요. 90일 안에 주문이 있는 검색어는 후보가 되지 않고, 광고센터 등록은 직접 「제거
            후 복사」로 해요.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input
              aria-label="제외 단어"
              placeholder={`${MIN}~${MAX}자`}
              maxLength={MAX}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && valid && !busy && add()}
            />
            <Button disabled={!valid || busy} onClick={add}>
              추가
            </Button>
          </div>
          {preview && (
            <div className="rounded-md border px-3 py-2 text-sm">
              <p>
                걸리는 검색어 <b>{preview.matchedCount}개</b> · 주문 있음(보호){' '}
                {preview.withOrdersCount}개
              </p>
              {preview.keywords.length > 0 && (
                <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                  {preview.keywords.map((k) => (
                    <li key={k.keyword}>
                      {k.keyword} · 30일 {won(k.adCost30)}
                      {k.orders90 > 0 && ` · 90일 주문 ${k.orders90}건`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            {terms.length === 0 && (
              <p className="text-xs text-muted-foreground">등록한 단어가 없습니다</p>
            )}
            {terms.map((t) => (
              <Badge key={t.id ?? t.term} variant="secondary" className="gap-1 pr-1">
                {t.term}
                <button
                  type="button"
                  aria-label={`${t.term} 삭제`}
                  disabled={busy || !t.id}
                  className="rounded-sm p-0.5 hover:bg-muted-foreground/20"
                  onClick={() => remove(t)}
                >
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            닫기
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface SuggestProps {
  campaignId: string
  /** 방금 제거한 검색어 */
  keywords: string[]
  existingTerms: string[]
  onClose: () => void
  onChanged: () => void
}

/** 제거 직후 「이 단어도 사전에 넣을까요?」 — 검색어에서 뽑은 2글자+ 토큰 후보 */
export function TermSuggestDialog({
  campaignId,
  keywords,
  existingTerms,
  onClose,
  onChanged,
}: SuggestProps) {
  const existing = new Set(existingTerms.map((t) => t.replace(/\s+/g, '').toLowerCase()))
  const tokens = [
    ...new Set(
      keywords
        .flatMap((k) => k.split(/\s+/))
        .filter((t) => t.length >= MIN && t.length <= MAX && !existing.has(t.toLowerCase()))
    ),
  ]
  const [picked, setPicked] = useState<string[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const noTokens = tokens.length === 0

  // 후보 단어가 없으면 열지 않고 바로 닫는다
  useEffect(() => {
    if (noTokens) onClose()
  }, [noTokens, onClose])

  const toggle = (t: string) => {
    const on = !picked.includes(t)
    setPicked((p) => (on ? [...p, t] : p.filter((x) => x !== t)))
    if (on && counts[t] === undefined) {
      fetchPreview(campaignId, t).then(
        (p) => setCounts((c) => ({ ...c, [t]: p.matchedCount })),
        () => undefined
      )
    }
  }

  const submit = async () => {
    setBusy(true)
    try {
      let added = 0
      for (const t of picked) {
        if ((await addTerm(campaignId, t)) === 'added') added += 1
        else toast.info(`「${t}」는 이미 사전에 있습니다`)
      }
      if (added) toast.success(`사전에 ${added}개를 추가했습니다`)
      onChanged()
      onClose()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '추가하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  if (noTokens) return null
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>이 단어도 사전에 넣을까요?</DialogTitle>
          <DialogDescription>
            사전에 넣으면 이 캠페인에서 같은 단어가 들어간 검색어가 제외 후보로 올라와요.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-1.5">
          {tokens.map((t) => {
            const on = picked.includes(t)
            return (
              <Button
                key={t}
                type="button"
                size="sm"
                variant={on ? 'default' : 'outline'}
                aria-pressed={on}
                onClick={() => toggle(t)}
              >
                {t}
                {on && counts[t] !== undefined && (
                  <span className="text-xs opacity-80">· {counts[t]}개</span>
                )}
              </Button>
            )
          })}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            건너뛰기
          </Button>
          <Button disabled={busy || picked.length === 0} onClick={submit}>
            사전에 추가
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
