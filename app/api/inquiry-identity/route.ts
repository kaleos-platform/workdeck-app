import { NextResponse } from 'next/server'
import { resolveSpaceContext } from '@/lib/api-helpers'
import { prisma } from '@/lib/prisma'
import { signInquiryIdentity } from '@/lib/inquiry/identity'

export async function POST(request: Request) {
  const context = await resolveSpaceContext()
  if ('error' in context) return context.error

  const body: unknown = await request.json().catch(() => null)
  const page = body && typeof body === 'object' && 'page' in body ? body.page : null
  if (
    typeof page !== 'string' ||
    !page.startsWith('/') ||
    page.startsWith('//') ||
    /[\\\x00-\x1f]/.test(page)
  ) {
    return NextResponse.json({ message: '올바른 페이지 경로가 필요합니다' }, { status: 400 })
  }
  const headers = { 'Cache-Control': 'no-store' }
  const secret = process.env.WORKDECK_INQUIRY_IDENTITY_SECRET
  if (!secret) return NextResponse.json({ token: null }, { headers })

  const { user, space } = context
  const profile = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true } })
  const name = profile?.name?.trim() || user.email?.split('@')[0]?.trim() || undefined
  const iat = Math.floor(Date.now() / 1000)
  const token = signInquiryIdentity(
    {
      v: 1,
      uid: user.id,
      ...(user.email ? { email: user.email } : {}),
      ...(name !== undefined ? { name: name.slice(0, 100) } : {}),
      account: space.name.trim().slice(0, 100),
      accountId: space.id,
      page: page.split(/[?#]/, 1)[0].slice(0, 300),
      iat,
      exp: iat + 600,
    },
    secret
  )
  return NextResponse.json({ token }, { headers })
}
