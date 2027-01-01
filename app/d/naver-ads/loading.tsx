export default function NaverAdsLoading() {
  return (
    <div aria-busy="true" aria-label="네이버 광고 개요 불러오는 중" className="space-y-4">
      <div className="h-8 w-24 animate-pulse rounded-md bg-muted" />
      <div className="h-16 animate-pulse rounded-md bg-muted" />
      <div className="h-56 animate-pulse rounded-md bg-muted" />
      <div className="h-64 animate-pulse rounded-md bg-muted" />
    </div>
  )
}
