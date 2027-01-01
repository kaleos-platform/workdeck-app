export default function NaverAdsSearchTermsLoading() {
  return (
    <div aria-busy="true" aria-label="검색어 성과 불러오는 중" className="space-y-4">
      <div className="h-8 w-24 animate-pulse rounded-md bg-muted" />
      <div className="h-16 animate-pulse rounded-md bg-muted" />
      <div className="h-56 animate-pulse rounded-md bg-muted" />
      <div className="h-64 animate-pulse rounded-md bg-muted" />
    </div>
  )
}
