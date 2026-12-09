'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { LogoColorField } from './logo-color-field'

export type BrandValues = {
  id: string
  name: string
  memo: string | null
  logoUrl: string | null
  accentColor: string | null
  homepageUrl: string | null
  contactEmail: string | null
  contactPhone: string | null
}

type Impact = { knowledge: number; brandSettings: number; scProfiles: number }

// 브랜드 새로 만들기·수정·삭제 팝업. 삭제는 함께 지워지는 건수를 보여 주고 그 건수로 한 번 더 확인받는다.
export function BrandDialog({
  spaceId,
  brand,
  onClose,
  onSaved,
  onDeleted,
}: {
  spaceId: string
  brand: BrandValues | null
  onClose: () => void
  onSaved: (brand: BrandValues) => void
  onDeleted: (id: string) => void
}) {
  const [form, setForm] = useState({
    name: brand?.name ?? '',
    memo: brand?.memo ?? '',
    logoUrl: brand?.logoUrl ?? '',
    accentColor: brand?.accentColor ?? '',
    homepageUrl: brand?.homepageUrl ?? '',
    contactEmail: brand?.contactEmail ?? '',
    contactPhone: brand?.contactPhone ?? '',
  })
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [impact, setImpact] = useState<Impact | null>(null)
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }))
  const base = `/api/spaces/${spaceId}/brands`

  async function save() {
    setBusy(true)
    setErrors({})
    try {
      const res = await fetch(brand ? `${base}/${brand.id}` : base, {
        method: brand ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        const fe = data?.errors?.fieldErrors as Record<string, string[]> | undefined
        if (fe) setErrors(Object.fromEntries(Object.entries(fe).map(([k, v]) => [k, v[0]])))
        toast.error(data?.message ?? '저장하지 못했습니다')
        return
      }
      toast.success(brand ? '브랜드를 수정했습니다' : '브랜드를 만들었습니다')
      onSaved(data.brand)
    } catch {
      toast.error('네트워크 오류로 저장하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  async function askDelete() {
    if (!brand) return
    setBusy(true)
    try {
      const res = await fetch(`${base}/${brand.id}`)
      const data = await res.json().catch(() => null)
      if (!res.ok) return toast.error(data?.message ?? '삭제 영향을 확인하지 못했습니다')
      setImpact(data.impact)
    } catch {
      toast.error('네트워크 오류로 삭제 영향을 확인하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  async function confirmDelete() {
    if (!brand || !impact) return
    setBusy(true)
    try {
      const res = await fetch(`${base}/${brand.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expected: impact }),
      })
      if (res.status === 204) {
        toast.success('브랜드를 삭제했습니다')
        return onDeleted(brand.id)
      }
      const data = await res.json().catch(() => null)
      // 그사이 함께 지워질 항목이 바뀌었으면 새 건수로 다시 확인받는다
      if (res.status === 409 && data?.impact) setImpact(data.impact)
      toast.error(data?.message ?? '삭제하지 못했습니다')
    } catch {
      toast.error('네트워크 오류로 삭제하지 못했습니다')
    } finally {
      setBusy(false)
    }
  }

  const err = (k: string) =>
    errors[k] ? <p className="text-xs text-destructive">{errors[k]}</p> : null

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        {impact ? (
          <>
            <DialogHeader>
              <DialogTitle>「{brand?.name}」 브랜드 삭제</DialogTitle>
              <DialogDescription>삭제하면 되돌릴 수 없습니다.</DialogDescription>
            </DialogHeader>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>응대 지식 {impact.knowledge}개가 함께 지워집니다.</li>
              <li>브랜드별 응대 설정 {impact.brandSettings}개가 함께 지워집니다.</li>
              <li>세일즈 콘텐츠 프로필 {impact.scProfiles}개가 함께 지워집니다.</li>
              <li>상품·문의·폼은 지워지지 않고 브랜드 연결만 풀립니다.</li>
            </ul>
            <DialogFooter>
              <Button variant="outline" onClick={() => setImpact(null)} disabled={busy}>
                돌아가기
              </Button>
              <Button variant="destructive" onClick={confirmDelete} disabled={busy}>
                {busy ? '삭제 중…' : '삭제'}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {brand ? `브랜드 수정 · ${brand.name}` : '새 브랜드 만들기'}
              </DialogTitle>
              <DialogDescription>비운 칸은 회사 정보를 씁니다.</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <LogoColorField
                spaceId={spaceId}
                logoUrl={form.logoUrl}
                accentColor={form.accentColor}
                onLogoChange={set('logoUrl')}
                onColorChange={set('accentColor')}
                hint="PNG·JPG, 1MB 이하. 메일 상단·문의 창 머리글에 보입니다."
                emptyColorHint="비우면 회사 강조색을 씁니다."
              />
              {err('accentColor')}
              <div className="space-y-2">
                <Label htmlFor="brand-name">브랜드명 *</Label>
                <Input
                  id="brand-name"
                  value={form.name}
                  maxLength={100}
                  onChange={(e) => set('name')(e.target.value)}
                />
                {err('name')}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="brand-email">브랜드 이메일</Label>
                  <Input
                    id="brand-email"
                    type="email"
                    value={form.contactEmail}
                    onChange={(e) => set('contactEmail')(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">이 브랜드 답장의 회신 주소</p>
                  {err('contactEmail')}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="brand-phone">브랜드 연락처</Label>
                  <Input
                    id="brand-phone"
                    placeholder="비우면 회사 연락처"
                    value={form.contactPhone}
                    onChange={(e) => set('contactPhone')(e.target.value)}
                  />
                  {err('contactPhone')}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="brand-home">홈페이지</Label>
                <Input
                  id="brand-home"
                  placeholder="https://"
                  inputMode="url"
                  value={form.homepageUrl}
                  onChange={(e) => set('homepageUrl')(e.target.value)}
                />
                {err('homepageUrl')}
              </div>
              <div className="space-y-2">
                <Label htmlFor="brand-memo">메모 (내부용)</Label>
                <Textarea
                  id="brand-memo"
                  rows={2}
                  maxLength={500}
                  value={form.memo}
                  onChange={(e) => set('memo')(e.target.value)}
                />
                {err('memo')}
              </div>
            </div>
            <DialogFooter className="sm:justify-between">
              {brand ? (
                <Button
                  variant="ghost"
                  className="text-destructive"
                  onClick={askDelete}
                  disabled={busy}
                >
                  삭제
                </Button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <Button variant="outline" onClick={onClose} disabled={busy}>
                  취소
                </Button>
                <Button onClick={save} disabled={busy}>
                  {busy ? '저장 중…' : '저장'}
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
