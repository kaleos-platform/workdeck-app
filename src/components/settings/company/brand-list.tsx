'use client'

/* eslint-disable @next/next/no-img-element -- 업로드된 공개 URL 로고 미리보기 */
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { BrandDialog, type BrandValues } from './brand-dialog'

export type BrandItem = BrandValues & {
  id: string
  _count: { products: number; inquiryForms: number }
}

const sorted = (list: BrandItem[]) => [...list].sort((a, b) => a.name.localeCompare(b.name, 'ko'))

// 설정 → 회사·브랜드 → 브랜드. 카드 클릭으로 편집 팝업을 연다(ADMIN 이상). 구성원은 읽기 전용.
export function BrandList({
  spaceId,
  canEdit,
  initial,
  onCountChange,
}: {
  spaceId: string
  canEdit: boolean
  initial: BrandItem[]
  onCountChange?: (count: number) => void
}) {
  const [brands, setBrands] = useState(sorted(initial))
  const [dialog, setDialog] = useState<{ brand: BrandItem | null } | null>(null)

  const update = (next: BrandItem[]) => {
    setBrands(sorted(next))
    onCountChange?.(next.length)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">
          브랜드별 로고·색·연락처는 그 브랜드의 문의 답장과 문의 창에 쓰입니다. 비운 칸은 회사
          정보를 씁니다.
          {!canEdit && ' 관리자만 수정할 수 있습니다.'}
        </p>
        {canEdit && (
          <Button size="sm" onClick={() => setDialog({ brand: null })}>
            <Plus className="mr-1 size-4" />새 브랜드
          </Button>
        )}
      </div>

      {brands.length === 0 ? (
        <p className="text-sm text-muted-foreground">등록된 브랜드가 없습니다</p>
      ) : (
        <ul className="grid max-w-4xl gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {brands.map((b) => {
            const inherits = !b.logoUrl && !b.accentColor && !b.contactEmail
            const card = (
              <>
                <div className="flex items-center gap-2">
                  <div className="flex size-10 items-center justify-center overflow-hidden rounded-md border border-dashed text-[11px] text-muted-foreground">
                    {b.logoUrl ? (
                      <img src={b.logoUrl} alt="" className="size-full object-contain" />
                    ) : (
                      '없음'
                    )}
                  </div>
                  {b.accentColor && (
                    <span
                      className="size-5 rounded border"
                      style={{ backgroundColor: b.accentColor }}
                      aria-label={`강조색 ${b.accentColor}`}
                    />
                  )}
                </div>
                <p className="mt-2 font-semibold">{b.name}</p>
                <p className="text-xs text-muted-foreground">
                  {inherits
                    ? '로고·색·이메일 없음 → 회사 정보 사용'
                    : b.contactEmail
                      ? `${b.contactEmail}`
                      : '이메일 없음 → 회사 정보 사용'}
                </p>
                <div className="mt-2 flex gap-1">
                  <Badge variant="secondary">상품 {b._count.products}</Badge>
                  {b._count.inquiryForms > 0 && (
                    <Badge variant="secondary">문의 폼 {b._count.inquiryForms}</Badge>
                  )}
                </div>
              </>
            )
            return (
              <li key={b.id}>
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => setDialog({ brand: b })}
                    className="w-full rounded-xl border p-4 text-left transition hover:bg-muted/40"
                    aria-label={`${b.name} 수정`}
                  >
                    {card}
                  </button>
                ) : (
                  <div className="rounded-xl border p-4">{card}</div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {dialog && (
        <BrandDialog
          spaceId={spaceId}
          brand={dialog.brand}
          onClose={() => setDialog(null)}
          onSaved={(saved) => {
            const prev = brands.find((x) => x.id === saved.id)
            const item: BrandItem = {
              ...saved,
              _count: prev?._count ?? { products: 0, inquiryForms: 0 },
            }
            update(prev ? brands.map((x) => (x.id === saved.id ? item : x)) : [...brands, item])
            setDialog(null)
          }}
          onDeleted={(id) => {
            update(brands.filter((x) => x.id !== id))
            setDialog(null)
          }}
        />
      )}
    </div>
  )
}
