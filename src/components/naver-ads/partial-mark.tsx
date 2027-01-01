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
        className="relative inline-flex size-6 items-center justify-center rounded-md align-middle text-amber-700 after:absolute after:-inset-y-2.5 after:-right-4 after:-left-1 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring dark:text-amber-400"
      >
        <TriangleAlert className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent onClick={stop} className="text-left text-xs font-normal whitespace-normal">
        {`수집 안 된 ${days}일이 빠져 있습니다`}
      </PopoverContent>
    </Popover>
  )
}
