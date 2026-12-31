import { useLayoutEffect, useRef, useState } from 'react'

export function useTableScrollEdges(hasRows: boolean) {
  const frame = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })

  useLayoutEffect(() => {
    if (!hasRows) return
    // 공용 Table과 검색 표 모두 table 바로 위 요소가 실제 스크롤 영역이다.
    const table = frame.current?.querySelector('table')
    const box = table?.parentElement
    if (!table || !box) return

    const measure = () => {
      const end = Math.max(0, box.scrollWidth - box.clientWidth)
      const x = Math.min(end, Math.max(0, box.scrollLeft))
      const left = x > 1
      const right = end - x > 1
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    observer.observe(table)
    box.addEventListener('scroll', measure, { passive: true })
    return () => {
      box.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [hasRows])

  return { frame, left: hasRows && edges.left, right: hasRows && edges.right }
}
