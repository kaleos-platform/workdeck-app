'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { SETTINGS_COMPANY_PATH } from '@/lib/deck-routes'

type Brand = { id: string; name: string; _count?: { products: number } }

// 브랜드 운영 → 브랜드 — 읽기 전용 목록(상품 수 확인용). 추가·수정·삭제는 설정 → 회사·브랜드에서 한다.
export function BrandManager() {
  const [brands, setBrands] = useState<Brand[] | null>(null)

  useEffect(() => {
    fetch('/api/sh/brands')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('브랜드 조회 실패'))))
      .then((data) => setBrands(data.brands ?? []))
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : '조회 실패')
        setBrands([])
      })
  }, [])

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100">
        브랜드 추가·수정은 <b>설정 → 회사·브랜드</b>에서 합니다.{' '}
        <Link href={`${SETTINGS_COMPANY_PATH}?tab=brands`} className="underline">
          브랜드 관리 열기 →
        </Link>
      </div>
      {brands === null ? (
        <p className="text-sm text-muted-foreground">불러오는 중...</p>
      ) : brands.length === 0 ? (
        <p className="text-sm text-muted-foreground">등록된 브랜드가 없습니다</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {brands.map((b) => (
            <li key={b.id}>
              <Badge variant="secondary">
                {b.name} · 상품 {b._count?.products ?? 0}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
