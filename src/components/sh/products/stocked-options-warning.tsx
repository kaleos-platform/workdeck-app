export type StockedOptionTarget = { id: string; name: string; totalStock: number }

/** 재고가 남은 옵션 삭제 확인 목록 — 옵션 표 일괄 삭제·속성 편집기 공용 */
export function StockedOptionsWarning({ options }: { options: StockedOptionTarget[] }) {
  if (options.length === 0) return null
  return (
    <div className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <p className="font-medium text-destructive">
        아래 옵션은 재고를 0으로 조정하고 삭제합니다. (재고 조정 기록이 남습니다)
      </p>
      <ul className="max-h-40 space-y-0.5 overflow-y-auto">
        {options.map((o) => (
          <li key={o.id} className="flex justify-between gap-2">
            <span className="truncate">{o.name}</span>
            <span className="shrink-0 tabular-nums">
              {o.totalStock === 0
                ? '보관 장소별 재고(합계 0) → 0'
                : `${o.totalStock.toLocaleString('ko-KR')}개 → 0`}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
