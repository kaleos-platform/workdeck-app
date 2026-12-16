import { redirect } from 'next/navigation'
import { resolveDeckContext } from '@/lib/api-helpers'
import { loadTodoView } from '@/lib/channel-orders/todo-view'
import { SELLER_HUB_BASE_PATH } from '@/lib/deck-routes'
import { ChannelOrderTodo } from '@/components/sh/shipping/channel-order-todo'

type Props = { searchParams: Promise<{ group?: string; channel?: string }> }

// ?group=B|E|A|D|OLD · ?channel=<channelId> — Slack 리포트 링크와 필터 칩이 쓴다. 잘못된 값은 loadTodoView 가 무시한다.
export default async function ChannelOrdersPage({ searchParams }: Props) {
  const ctx = await resolveDeckContext('seller-hub')
  if ('error' in ctx) redirect(SELLER_HUB_BASE_PATH)
  const { group, channel } = await searchParams
  const view = await loadTodoView(ctx.space.id, new Date(), { group, channel })
  return <ChannelOrderTodo view={view} group={group ?? null} channel={channel ?? null} />
}
