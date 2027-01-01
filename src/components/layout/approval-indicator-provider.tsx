'use client'

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { usePathname } from 'next/navigation'
import { z } from 'zod'

const summary = z.object({
  total: z.number().int().nonnegative(),
  items: z
    .array(
      z.object({
        id: z.string(),
        deckKey: z.string(),
        safeSummary: z.string(),
        createdAt: z.string().datetime(),
        reviewOnlyPath: z.string().nullable(),
      })
    )
    .max(4),
})

type State = {
  status: 'loading' | 'ready' | 'error' | 'hidden'
  data?: z.infer<typeof summary>
}
const Context = createContext<State & { refresh: () => void }>({
  status: 'loading',
  refresh: () => {},
})

export function useApprovalIndicator() {
  return useContext(Context)
}

export function ApprovalIndicatorProvider({
  enabled,
  hub,
  children,
}: {
  enabled: boolean
  hub: boolean
  children: ReactNode
}) {
  const pathname = usePathname()
  const [state, setState] = useState<State>({ status: enabled ? 'loading' : 'hidden' })
  const lastFetch = useRef<number | null>(null)
  const current = useRef<AbortController | null>(null)

  const refresh = useCallback(async () => {
    if (!enabled || document.visibilityState === 'hidden') return
    current.current?.abort()
    const controller = new AbortController()
    current.current = controller
    lastFetch.current = Date.now()
    try {
      const response = await fetch(
        '/api/agent/actions?status=PENDING&view=indicator&limit=' + (hub ? '0' : '4'),
        {
          cache: 'no-store',
          signal: controller.signal,
        }
      )
      if (controller.signal.aborted) return
      if ([401, 403, 404].includes(response.status)) {
        setState({ status: 'hidden' })
        return
      }
      if (!response.ok) throw new Error('승인 표시 조회 실패')
      const data = summary.parse(await response.json())
      if (!controller.signal.aborted) setState({ status: 'ready', data })
    } catch {
      if (!controller.signal.aborted) setState({ status: 'error' })
    }
  }, [enabled, hub])

  useEffect(() => {
    if (!enabled) return
    void refresh()
    function onVisible() {
      if (
        document.visibilityState === 'visible' &&
        (lastFetch.current === null || Date.now() - lastFetch.current >= 30_000)
      ) {
        void refresh()
      }
    }
    window.addEventListener('workdeck:approvals-changed', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      current.current?.abort()
      window.removeEventListener('workdeck:approvals-changed', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, pathname, refresh])

  return <Context.Provider value={{ ...state, refresh }}>{children}</Context.Provider>
}
