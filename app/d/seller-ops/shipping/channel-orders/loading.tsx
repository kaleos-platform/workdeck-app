const bar = 'animate-pulse rounded-md bg-muted'

export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="채널 주문 대조 불러오는 중">
      <div className={`${bar} h-8 w-48`} />
      <div className={`${bar} h-4 w-96 max-w-full`} />
      <div className={`${bar} h-9 w-full`} />
      <div className={`${bar} h-9 w-full`} />
      <div className={`${bar} h-9 w-full`} />
    </div>
  )
}
