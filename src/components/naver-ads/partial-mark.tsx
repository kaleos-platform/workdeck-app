'use client'

import { TriangleAlert } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

// Portal 이어도 React 이벤트는 표 행으로 버블링한다
const stop = (e: React.MouseEvent) => e.stopPropagation()

export function PartialMark({ days }: { days: number }) {
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label={`수집되지 않아 빠진 날 ${days}일`}
        onClick={stop}
        className="inline-flex size-6 items-center justify-center rounded-md align-middle text-amber-700 focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-400"
      >
        <TriangleAlert className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent onClick={stop} className="text-left text-xs font-normal whitespace-normal">
        {`이 계정은 ${days}일이 수집되지 않아 빠져 있습니다`}
      </PopoverContent>
    </Popover>
  )
}
