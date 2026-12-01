import { redirect } from 'next/navigation'
import { getUser } from '@/hooks/use-user'
import { prisma } from '@/lib/prisma'
import { MyDeckClient } from '@/components/my-deck/my-deck-client'
import { listMemberships, resolveCurrentMembership } from '@/lib/spaces/current-space'
import {
  findTrialUsedElsewhere,
  isCheckoutPausedFor,
  resolveEntitlement,
} from '@/lib/billing/entitlement'
import { isReservationOnly } from '@/lib/billing/reservation-rules'
import { effectivePrice } from '@/lib/billing/pricing'
import { findClosedDecks } from '@/lib/billing/deck-release'

function findMembership(where: { userId: string; spaceId?: string }) {
  return prisma.spaceMember.findFirst({
    where,
    select: {
      role: true,
      space: {
        select: {
          id: true,
          name: true,
          deckInstances: {
            // 전역 비활성(DeckApp.isActive=false) deck은 설치돼 있어도 노출 금지.
            // 구 분리형 hiring-posts/hiring-applicants가 recruiting으로 통합된 뒤
            // orphan DeckInstance로 남아 my-deck에 새어나오던 문제 차단.
            where: { isActive: true, deckApp: { isActive: true } },
            include: {
              deckApp: {
                select: { id: true, name: true, description: true },
              },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      },
    },
  })
}

export default async function MyDeckPage({
  searchParams,
}: {
  searchParams: Promise<{ spaceId?: string | string[] }>
}) {
  const user = await getUser()
  if (!user) redirect('/login')

  // 초대 수락 후 /my-deck?spaceId=… 로 들어온다 — 그 Space 구성원이면 그 Space를 보여준다.
  // 구성원이 아니면 현재 Space. 초대 수락은 쿠키도 맞춰 /my-deck 로 오며, 이 query 는 옛 링크 호환용이다.
  const { spaceId } = await searchParams
  const requested = typeof spaceId === 'string' && spaceId ? spaceId : undefined
  // 비구성원 요청(forbidden)은 403 대신 기본 Space로 돌아간다.
  let current = await resolveCurrentMembership(user.id, requested)
  if (current && 'forbidden' in current) current = await resolveCurrentMembership(user.id)
  if (!current || 'forbidden' in current) redirect('/workspace-setup')

  const membership = await findMembership({ userId: user.id, spaceId: current.space.id })
  if (!membership) redirect('/workspace-setup')

  const { space } = membership
  const activeDeckIds = space.deckInstances.map((instance) => instance.deckApp.id)

  // 구독 해제 버튼은 실제로 과금 중인 업무에만 노출한다.
  // Trial·면제·무료 베타는 해제할 구독 아이템이 없어 cancelDeck이 404를 낸다.
  const subscription = await prisma.spaceSubscription.findUnique({
    where: { spaceId: space.id },
    select: {
      status: true,
      items: {
        where: { type: 'DECK' },
        select: { deckAppId: true, status: true, lockedPrice: true, awaitingTrialEnd: true },
      },
    },
  })
  const subscribedDeckIds =
    subscription?.items.filter((item) => item.status === 'ACTIVE').map((item) => item.deckAppId) ??
    []
  // 체험 중 구독 예약(결제 전) — 해지 대신 「예약 취소」로 보인다
  const reservedDeckIds =
    subscription?.items
      .filter((item) => item.status === 'ACTIVE' && item.awaitingTrialEnd)
      .map((item) => item.deckAppId) ?? []

  // 유료 업무를 추가하려면 구독이 선행되어야 한다. 클라이언트가 추가 전에
  // 구독 확인 모달을 띄울지 판단할 수 있도록 가격·결제수단·접근권한을 함께 내린다.
  const [entitlement, billingProducts, billingMethod] = await Promise.all([
    resolveEntitlement(space.id),
    prisma.billingDeckProduct.findMany({
      where: { isActive: true },
      select: { id: true, name: true, pricingMode: true, monthlyPrice: true },
    }),
    prisma.billingMethod.findFirst({
      where: { spaceId: space.id, isDefault: true },
      select: { cardSummary: true },
    }),
  ])

  // 소유자가 다른 작업 공간에서 이미 체험한 업무 — 체험 없이 구독부터 시작한다.
  const trialUsedElsewhere = new Set(
    await findTrialUsedElsewhere(
      space.id,
      billingProducts.map((p) => p.id)
    )
  )

  const availableDecks = await prisma.deckApp.findMany({
    where:
      activeDeckIds.length > 0
        ? {
            isActive: true,
            id: { notIn: activeDeckIds },
          }
        : { isActive: true },
    select: { id: true, name: true, description: true },
    orderBy: { name: 'asc' },
  })
  // 준비중 업무 — 카드는 보여주되 추가 버튼 대신 「준비중」 (서버 API 도 같은 판정으로 막는다)
  const closed = new Set(
    await findClosedDecks(
      space.id,
      availableDecks.map((d) => d.id)
    )
  )

  return (
    <MyDeckClient
      spaceName={space.name}
      spaces={(await listMemberships(user.id)).map((m) => ({
        id: m.space.id,
        name: m.space.name,
        role: m.role,
      }))}
      // 칩은 사이드바와 같은 현재 작업 공간(쿠키) 기준 — 옛 ?spaceId 링크로 다른 공간을 보고 있으면 그 칩을 눌러 전환한다.
      currentSpaceId={
        requested
          ? ((await resolveCurrentMembership(user.id).then((m) =>
              m && !('forbidden' in m) ? m.space.id : null
            )) ?? space.id)
          : space.id
      }
      pageSpaceId={space.id}
      activeDecks={space.deckInstances.map((instance) => instance.deckApp)}
      availableDecks={availableDecks.map((d) => ({ ...d, comingSoon: closed.has(d.id) }))}
      subscribedDeckIds={subscribedDeckIds}
      reservedDeckIds={reservedDeckIds}
      reservationOnly={isReservationOnly(subscription?.items ?? [])}
      checkoutPaused={isCheckoutPausedFor(space.id)}
      isOwner={membership.role === 'OWNER'}
      cardSummary={billingMethod?.cardSummary ?? null}
      hasActiveSubscription={
        subscription?.status === 'ACTIVE' || subscription?.status === 'PAST_DUE'
      }
      billing={billingProducts.map((product) => ({
        id: product.id,
        pricingMode: product.pricingMode,
        // 이전 고객 보장가가 있으면 확인 모달에 실제 청구액을 보여준다 (ENDED 아이템에 남아 있음)
        monthlyPrice: effectivePrice(
          subscription?.items.find((i) => i.deckAppId === product.id)?.lockedPrice,
          product.monthlyPrice
        ),
        listPrice: product.monthlyPrice,
        allowed: entitlement.decks[product.id]?.allowed ?? false,
        reason: entitlement.decks[product.id]?.reason ?? null,
        trialEndsAt: entitlement.decks[product.id]?.trialEndsAt?.toISOString() ?? null,
        graceEndsAt: entitlement.decks[product.id]?.graceEndsAt?.toISOString() ?? null,
        trialUsedElsewhere: trialUsedElsewhere.has(product.id),
      }))}
    />
  )
}
