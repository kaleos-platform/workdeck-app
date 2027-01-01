'use client'

import { Info } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { CONV_METHOD_HELP } from '@/lib/naver-ads/format'

// Portal 이어도 React 이벤트는 표 행으로 버블링한다
const stop = (e: React.MouseEvent) => e.stopPropagation()

export function ConvHelp() {
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        aria-label="직접·간접 전환 설명"
        onClick={stop}
        className="relative inline-flex size-6 items-center justify-center rounded-md align-middle text-muted-foreground after:absolute after:-top-2 after:-right-5 after:-bottom-3 after:left-0 after:content-[''] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Info className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent
        onClick={stop}
        className="space-y-2 text-left text-xs font-normal whitespace-normal"
      >
        <dl className="space-y-2">
          <div>
            <dt className="font-medium">직접 전환</dt>
            <dd className="text-muted-foreground">{CONV_METHOD_HELP.direct}</dd>
          </div>
          <div>
            <dt className="font-medium">간접 전환</dt>
            <dd className="text-muted-foreground">{CONV_METHOD_HELP.indirect}</dd>
          </div>
        </dl>
        <a
          href={CONV_METHOD_HELP.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="text-muted-foreground underline underline-offset-4"
        >
          출처
        </a>
      </PopoverContent>
    </Popover>
  )
}
