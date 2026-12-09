import { BrandManager } from '@/components/sh/products/brand-manager'

export default function BrandsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">브랜드</h1>
        <p className="text-sm text-muted-foreground">상품에 연결된 브랜드를 확인합니다</p>
      </div>
      <BrandManager />
    </div>
  )
}
