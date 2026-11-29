import { NextResponse } from 'next/server'
import { requireAdminPermission } from '@/lib/admin/auth'
import { getSubscriptionAccessOverview } from '@/lib/billing/subscription-admin'

export async function GET() {
  const auth = await requireAdminPermission('SUBSCRIPTIONS')
  if (!auth.ok) return auth.response
  try {
    return NextResponse.json(await getSubscriptionAccessOverview())
  } catch {
    return NextResponse.json({ message: '구독 현황을 불러오지 못했습니다' }, { status: 500 })
  }
}
