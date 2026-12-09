'use client'

import { useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CompanyInfoForm, type CompanyValues } from './company-info-form'
import { BrandList, type BrandItem } from './brand-list'

export type CompanyTab = 'company' | 'brands'

// 설정 → 회사·브랜드. 탭은 ?tab=company|brands 로 URL 에 둔다(설정 탭 원칙).
export function CompanyBrandTabs({
  spaceId,
  canEdit,
  initialTab,
  company,
  defaultCompanyName,
  brands,
}: {
  spaceId: string
  canEdit: boolean
  initialTab: CompanyTab
  company: CompanyValues | null
  defaultCompanyName: string
  brands: BrandItem[]
}) {
  const router = useRouter()
  const pathname = usePathname()
  const [tab, setTab] = useState<CompanyTab>(initialTab)
  const [brandCount, setBrandCount] = useState(brands.length)

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => {
        setTab(v as CompanyTab)
        router.replace(`${pathname}?tab=${v}`, { scroll: false })
      }}
      className="space-y-4"
    >
      <TabsList>
        <TabsTrigger value="company">회사 정보</TabsTrigger>
        <TabsTrigger value="brands">브랜드 {brandCount}</TabsTrigger>
      </TabsList>
      <TabsContent value="company">
        <CompanyInfoForm
          spaceId={spaceId}
          canEdit={canEdit}
          initial={company}
          defaultCompanyName={defaultCompanyName}
        />
      </TabsContent>
      <TabsContent value="brands">
        <BrandList
          spaceId={spaceId}
          canEdit={canEdit}
          initial={brands}
          onCountChange={setBrandCount}
        />
      </TabsContent>
    </Tabs>
  )
}
