// deck 단위 entitlement — DB 래퍼. 순수 판정 로직은 entitlement-core.ts.
import { withdrawnTrialDecks } from '@/lib/account/withdrawn'
import { prisma } from '@/lib/prisma'
import { buildAppUrl } from '@/lib/domain'
import { DECK_CATALOG_DEFAULTS } from './catalog-defaults'
import { subscribeLinkPath } from './subscribe-link'
import type { Prisma } from '@/generated/prisma/client'
import {
  evaluateDeckAccess,
  TRIAL_DAYS,
  type DeckAccess,
  type SubscriptionInput,
} from './entitlement-core'

export * from './entitlement-core'

// 토스 계약 전 결제 일시 중지 스위치 — 결제 차단(assertCheckoutOpen)과 잠금 보류가 같은 판정을 쓴다
export function isCheckoutPaused(): boolean {
  return process.env.BILLING_CHECKOUT_PAUSED === '1'
}

// BILLING_CHECKOUT_ALLOW_SPACES(쉼표 구분 spaceId) 공간은 중지 중에도 결제가 열린 공간으로 본다 — 토스 심사용.
// 결제 차단과 잠금 보류가 같이 풀려야 업무 추가 → 구독 결제 흐름이 실제와 같다.
export function isCheckoutPausedFor(spaceId: string): boolean {
  if (!isCheckoutPaused()) return false
  const allowed = (process.env.BILLING_CHECKOUT_ALLOW_SPACES ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return !allowed.includes(spaceId)
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 24 * 60 * 60 * 1000)
}

export interface SpaceEntitlement {
  allowedDecks: string[]
  lockedDecks: string[]
  // deck별 상세 (배너·UI용)
  decks: Record<string, DeckAccess & { trialEndsAt: Date | null; exempt: boolean }>
  trialEndsAt: Date | null
  exempt: boolean
}

// Space 전체 entitlement 조회 (DB 접근 래퍼)
export async function resolveEntitlement(
  spaceId: string,
  db: Prisma.TransactionClient = prisma
): Promise<SpaceEntitlement> {
  const now = new Date()
  const [products, subscription, instances, policies] = await Promise.all([
    db.billingDeckProduct.findMany({ where: { isActive: true } }),
    db.spaceSubscription.findUnique({
      where: { spaceId },
      include: {
        items: {
          where: { type: 'DECK', status: { in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] } },
          select: { deckAppId: true },
        },
      },
    }),
    db.deckInstance.findMany({
      where: { spaceId },
      select: { deckAppId: true, createdAt: true },
    }),
    db.spaceDeckAccess.findMany({ where: { spaceId } }),
  ])

  const subInput: SubscriptionInput | null = subscription
    ? {
        status: subscription.status,
        trialEndsAt: subscription.trialEndsAt,
        currentPeriodEnd: subscription.currentPeriodEnd,
        exemptFlag: subscription.exemptFlag,
        activeDeckItemIds: subscription.items.map((i) => i.deckAppId),
      }
    : null

  const policyMap = new Map(policies.map((p) => [p.deckAppId, p]))
  const instanceMap = new Map(instances.map((i) => [i.deckAppId, i.createdAt]))
  const decks: Record<string, DeckAccess & { trialEndsAt: Date | null; exempt: boolean }> = {}
  const allowedDecks: string[] = []
  const lockedDecks: string[] = []

  for (const product of products) {
    const access = evaluateDeckAccess({
      product,
      deckAccess: policyMap.get(product.id),
      subscription: subInput,
      deckInstanceCreatedAt: instanceMap.get(product.id) ?? null,
      now,
      checkoutPaused: isCheckoutPausedFor(spaceId),
    })
    decks[product.id] = {
      ...access,
      trialEndsAt: policyMap.get(product.id)?.trialEndsAt ?? null,
      exempt: Boolean(subscription?.exemptFlag || policyMap.get(product.id)?.exemptFlag),
    }
    if (access.allowed) allowedDecks.push(product.id)
    else lockedDecks.push(product.id)
  }

  return {
    allowedDecks,
    lockedDecks,
    decks,
    trialEndsAt: subscription?.trialEndsAt ?? null,
    exempt: subscription?.exemptFlag ?? false,
  }
}

export async function canUseDeck(
  spaceId: string,
  deckAppId: string,
  db: Prisma.TransactionClient = prisma
): Promise<boolean> {
  const product = await db.billingDeckProduct.findUnique({ where: { id: deckAppId } })
  // 과금 카탈로그에 없는 deck(비활성 6종 등)은 billing 관할 밖 — 기존 동작 유지
  if (!product || !product.isActive) return true
  if (product.pricingMode === 'FREE_BETA') return true

  const entitlement = await resolveEntitlement(spaceId, db)
  return entitlement.decks[deckAppId]?.allowed ?? false
}

// deck mutation API 공통 가드 — readonly(만료) Space의 쓰기 차단, 조회는 통과.
// 각 deck의 mutation 라우트에 점진 적용한다. 반환: 차단 사유 문자열 | null(허용).
export async function assertDeckWritable(
  spaceId: string,
  deckAppId: string
): Promise<string | null> {
  if (await canUseDeck(spaceId, deckAppId)) return null
  return '구독이 만료되어 조회만 가능합니다'
}

// 에이전트 도구 scope 접두 → Deck. 여기 없는 scope(meta·google·naver·secret·feedback 등)는 Deck 이 아니라 검사하지 않는다.
const AGENT_DECK_BY_SCOPE_PREFIX: Record<string, string> = {
  sellerhub: 'seller-hub',
  finance: 'finance',
  ads: 'coupang-ads',
  sc: 'sales-content',
  hiring: 'recruiting',
  inquiry: 'inquiry',
  company: 'company-admin',
}

export function deckForScope(scope: string | null | undefined): string | null {
  if (!scope) return null
  return AGENT_DECK_BY_SCOPE_PREFIX[scope.split(':')[0]] ?? null
}

// 에이전트 경로 Deck 검사 — 활성(DeckInstance.isActive) + 이용권(canUseDeck). 사용 불가면 안내 문구, 가능하면 null.
// Deck 목록 밖 키는 null. 조회 오류는 그대로 던진다(호출자가 거부로 처리 = fail closed).
// 트랜잭션 안에서는 반드시 tx 를 넘긴다(운영 풀 max=1 — 전역 prisma 를 쓰면 교착).
export async function deckUnavailableReason(
  spaceId: string,
  deckKey: string,
  db: Prisma.TransactionClient = prisma
): Promise<string | null> {
  const deck = DECK_CATALOG_DEFAULTS.find((d) => d.id === deckKey)
  if (!deck) return null
  const instance = await db.deckInstance.findUnique({
    where: { spaceId_deckAppId: { spaceId, deckAppId: deckKey } },
    select: { isActive: true },
  })
  if (!instance?.isActive) {
    return `‘${deck.name}’ 업무가 이 공간에서 켜져 있지 않습니다. 관리자가 업무 홈에서 켜야 합니다.`
  }
  if (!(await canUseDeck(spaceId, deckKey, db))) {
    return `‘${deck.name}’ 업무는 구독(또는 체험)이 필요합니다: ${buildAppUrl(subscribeLinkPath(deckKey, spaceId))}`
  }
  return null
}

// 워커 수집 게이트: coupang-ads 데이터는 Workspace 스코프지만 entitlement는 Space 축.
// Workspace.spaceId(명시 FK)의 Space로만 판정한다. FK가 비어 있으면 수집을 거부한다.
// 예전 역참조(ownerId → 역할과 무관한 최고참 멤버십)는 OWNER가 아닌 Space나 이미 다른 Workspace가
// 차지한 Space의 구독으로 수집 여부를 정하게 되므로 쓰지 않는다. 미연결 Workspace는 명시적 매핑이 필요하다.
export async function canWorkspaceCollect(workspaceId: string): Promise<boolean> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { spaceId: true },
  })
  if (!workspace?.spaceId) return false
  return canUseDeck(workspace.spaceId, 'coupang-ads')
}

// 이 Space 의 OWNER 가 OWNER 인 다른 Space 에서 이미 체험을 시작한 업무 id 들(체험은 OWNER 사용자당 업무별 1회).
export async function findTrialUsedElsewhere(
  spaceId: string,
  deckAppIds: string[],
  db: Prisma.TransactionClient = prisma
): Promise<string[]> {
  if (deckAppIds.length === 0) return []
  const rows = await db.spaceDeckAccess.findMany({
    where: {
      deckAppId: { in: deckAppIds },
      trialEndsAt: { not: null },
      space: {
        id: { not: spaceId },
        members: {
          some: {
            role: 'OWNER',
            user: { spaceMemberships: { some: { spaceId, role: 'OWNER' } } },
          },
        },
      },
    },
    select: { deckAppId: true },
  })
  const used = new Set(rows.map((r) => r.deckAppId))
  // 탈퇴 후 같은 이메일로 다시 가입한 소유자 — 보관된 이메일 해시로 이전 체험을 이어 센다(3년).
  if (process.env.CUSTOMER_HMAC_KEY) {
    const owners = await db.spaceMember.findMany({
      where: { spaceId, role: 'OWNER' },
      select: { user: { select: { email: true } } },
    })
    const rest = deckAppIds.filter((id) => !used.has(id))
    for (const id of await withdrawnTrialDecks(
      owners.map((o) => o.user.email),
      rest,
      db
    ))
      used.add(id)
  }
  return [...used]
}

// 업무별 최초 활성화 시 7일. 비활성화·재추가·동시 요청도 기존 종료일을 덮어쓰지 않는다.
export async function ensureTrialStarted(
  spaceId: string,
  deckAppId: string,
  db: Prisma.TransactionClient = prisma,
  { trialOncePerOwner = true }: { trialOncePerOwner?: boolean } = {}
): Promise<boolean> {
  const [subscription, product, policy] = await Promise.all([
    db.spaceSubscription.findUnique({
      where: { spaceId },
      include: {
        items: {
          where: { type: 'DECK', deckAppId, status: { in: ['ACTIVE', 'CANCEL_AT_PERIOD_END'] } },
        },
      },
    }),
    db.billingDeckProduct.findUnique({ where: { id: deckAppId } }),
    db.spaceDeckAccess.findUnique({ where: { spaceId_deckAppId: { spaceId, deckAppId } } }),
  ])
  if (!product?.isActive || product.pricingMode !== 'SUBSCRIPTION') return false
  if (subscription?.exemptFlag || policy?.exemptFlag || policy?.trialEndsAt) return false
  if (
    subscription &&
    ['ACTIVE', 'PAST_DUE'].includes(subscription.status) &&
    subscription.items.length > 0
  )
    return false
  // 다른 OWNER Space 에서 이미 체험한 업무는 체험을 주지 않는다 → canUseDeck 가 LOCKED 로 막아 구독이 필요해진다.
  if (trialOncePerOwner && (await findTrialUsedElsewhere(spaceId, [deckAppId], db)).length > 0)
    return false
  const trialEndsAt = addDays(new Date(), TRIAL_DAYS)
  // 빈 upsert는 Prisma의 SELECT+INSERT로 처리될 수 있어 동시 요청에 안전한 ON CONFLICT를 사용한다.
  const created = await db.spaceDeckAccess.createMany({
    data: [{ spaceId, deckAppId, trialEndsAt }],
    skipDuplicates: true,
  })
  // 면제만 관리하던 레코드에서 최초 체험을 시작하는 경우도 원자적으로 한 번만 설정한다.
  const updated = await db.spaceDeckAccess.updateMany({
    where: { spaceId, deckAppId, trialEndsAt: null, exemptFlag: false },
    data: { trialEndsAt },
  })
  // 실제로 쓴 행 수로 판정 — 동시 요청 중 정확히 하나만 true.
  return created.count + updated.count > 0
}
