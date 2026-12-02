import { notFound } from 'next/navigation'
import { requireAdminPermission } from '@/lib/admin/auth'
import { prisma } from '@/lib/prisma'
import { listReleasedDeckIdsStrict } from '@/lib/billing/deck-release'
import { DECK_META } from '@/lib/deck-meta'
import { decryptPii } from '@/lib/del/encryption'
import { leadSignupSource, leadSignupUrl } from '@/lib/marketing/lead-signup'
import { LeadsTable } from '@/components/admin/leads-table'
import type { MarketingLeadStatus } from '@/generated/prisma/client'

const STATUSES: MarketingLeadStatus[] = ['NEW', 'CONTACTED', 'CONVERTED', 'DROPPED']

export default async function AdminLeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>
}) {
  // layout 가드와 별개로 PII 를 직접 읽는 페이지라 한 번 더 확정 검증한다
  const auth = await requireAdminPermission('LEADS')
  if (!auth.ok) notFound()

  const { status } = await searchParams
  const filter = STATUSES.find((s) => s === status)
  const rows = await prisma.marketingLead.findMany({
    where: filter ? { status: filter } : undefined,
    orderBy: { createdAt: 'desc' },
    take: 200,
  })
  const emails = [...new Set(rows.map((r) => r.email.trim().toLowerCase()))]
  // 공개 판정은 fallback 없는 직접 조회 — 실패하면 준비중으로 단정하지 않고 페이지 오류로 둔다.
  const [sameEmailLeads, users, releasedIdList] = emails.length
    ? await Promise.all([
        prisma.marketingLead.findMany({
          where: { email: { in: emails, mode: 'insensitive' } },
          select: { id: true, email: true, status: true, deck: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        prisma.user.findMany({
          where: { email: { in: emails, mode: 'insensitive' } },
          select: { email: true, createdAt: true },
        }),
        listReleasedDeckIdsStrict(),
      ])
    : [[], [], [] as string[]]
  const counts = new Map<string, number>()
  const releasedIds = new Set(releasedIdList)
  const runningDecks = releasedIdList.flatMap((id) =>
    id in DECK_META ? [DECK_META[id as keyof typeof DECK_META].name] : []
  )
  const firstActive = new Map<string, string>()
  const releasedLeadEmails = new Set<string>()
  for (const lead of sameEmailLeads) {
    const email = lead.email.trim().toLowerCase()
    counts.set(email, (counts.get(email) ?? 0) + 1)
    if (lead.status === 'DROPPED') continue
    // 링크 대상: 공개 업무 리드 우선, 없으면(운영 중 업무가 있을 때) 첫 활성 리드
    const isReleasedLead = releasedIds.has(lead.deck)
    if (isReleasedLead && !releasedLeadEmails.has(email)) {
      releasedLeadEmails.add(email)
      firstActive.set(email, lead.id)
    } else if (!isReleasedLead && runningDecks.length > 0 && !firstActive.has(email)) {
      firstActive.set(email, lead.id)
    }
  }
  const joinedAt = new Map(
    users.map((u) => [u.email.trim().toLowerCase(), u.createdAt.toISOString()])
  )
  const linkErrors: string[] = []
  const leads = rows.map((r) => {
    const email = r.email.trim().toLowerCase()
    let canSend = false
    const firstId = firstActive.get(email)
    // 가입자 행에는 재발송 링크를 만들지 않는다. 링크는 계정 생성 권한이라 브라우저로 내려보내지 않고
    // 서명 가능 여부만 확인한다(실제 링크는 서버가 메일로만 보낸다).
    if (firstId && !joinedAt.has(email)) {
      try {
        leadSignupUrl({ id: firstId, email }, '/my-deck')
        canSend = true
      } catch (err) {
        // 키 오류 때 발송 버튼만 비활성화한다. 행마다 같은 오류라 아래에서 한 번만 남긴다.
        linkErrors.push((err as Error)?.message)
      }
    }
    return {
      id: r.id,
      deck: r.deck,
      name: r.name,
      phone: decryptPii(r.phoneEnc, r.phoneIv),
      email: r.email,
      companyName: r.companyName,
      position: r.position,
      employeeCount: r.employeeCount,
      status: r.status,
      memo: r.memo ?? '',
      createdAt: r.createdAt.toISOString(),
      source: leadSignupSource(r),
      applicationCount: counts.get(email) ?? 1,
      joinedAt: joinedAt.get(email) ?? null,
      invitedAt: r.invitedAt?.toISOString() ?? null,
      canSend,
      hasReleasedLead: releasedLeadEmails.has(email),
      hasLink: firstActive.has(email),
    }
  })
  if (linkErrors.length) console.error('[admin/leads] 가입 링크 생성 실패:', linkErrors[0])

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">도입 신청</h1>
        <p className="text-sm text-muted-foreground">
          마케팅 랜딩에서 접수된 도입 신청 (최근 200건)
        </p>
      </div>
      <LeadsTable
        leads={leads}
        runningDecks={runningDecks}
        status={filter ?? ''}
        statuses={STATUSES}
      />
    </div>
  )
}
