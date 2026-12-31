'use client'

import type { ReactNode } from 'react'
import { useBelowSm } from '@/hooks/use-below-sm'
import { cn } from '@/lib/utils'
import { useTableScrollEdges } from './use-table-scroll-edges'
import styles from './order-table-frame.module.css'

export function OrderTableFrame({
  children,
  hasRows,
  sticky = false,
}: {
  children: ReactNode
  hasRows: boolean
  sticky?: boolean
}) {
  const mobile = useBelowSm()
  const { frame, left, right } = useTableScrollEdges(hasRows)

  return (
    <>
      {mobile && hasRows && (
        <p className={cn('text-xs text-muted-foreground', !right && 'invisible')}>
          옆으로 밀어 더 보기
        </p>
      )}
      <div
        ref={frame}
        data-scroll-left={left}
        data-scroll-right={right}
        className={sticky ? cn(styles.detail, 'rounded-md border') : styles.search}
      >
        {sticky ? children : <div className="overflow-x-auto rounded-lg border">{children}</div>}
      </div>
    </>
  )
}
