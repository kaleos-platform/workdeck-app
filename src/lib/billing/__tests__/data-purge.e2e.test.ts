/** @jest-environment node */
// 미구독 업무 데이터 파기 e2e — dev DB 전용. Storage·메일은 mock 이라 실제 삭제·발송은 없다.
// 실행: npx jest -c jest.config.e2e.ts --runInBand src/lib/billing/__tests__/data-purge.e2e.test.ts
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { runDeckDataPurge } from '../data-purge'
import { isPurgeRunning } from '../purge-lock'
import { purgeEligibleAt } from '../trial-days'
import { listCleanupFiles, removeCleanupFiles } from '@/lib/hiring/cleanup-storage'
import { sendEmail } from '@/lib/email/send'

jest.mock('@/lib/hiring/cleanup-storage', () => ({
  removeCleanupFiles: jest.fn(async () => undefined),
  listCleanupFiles: jest.fn(async () => []),
}))
jest.mock('@/lib/slack/send-notification', () => ({
  sendSystemNotification: jest.fn(async () => true),
}))
jest.mock('@/lib/email/send', () => ({
  ...jest.requireActual('@/lib/email/send'),
  sendEmail: jest.fn(async () => true),
}))

const DAY = 86_400_000
const DECK = 'recruiting'
const cuidLike = () => `c${randomUUID().replaceAll('-', '').slice(0, 24)}`
const hex64 = () => (randomUUID() + randomUUID()).replaceAll('-', '')
const runId = randomUUID().slice(0, 8)
const startedAt = new Date()

const spaceIds: string[] = []
const userIds: string[] = []
const sampleTemplateIds: string[] = []
let savedProduct: Awaited<ReturnType<typeof prisma.billingDeckProduct.findUnique>> = null

type Fixture = Awaited<ReturnType<typeof makeSpace>>

// 공간 + OWNER + 체험 종료 trialEndsAt(기본 40일 전) + (옵션) 발송 완료 안내 8일 전
async function makeSpace(label: string, { trialAgoDays = 40, notice = true, owners = 1 } = {}) {
  const id = cuidLike()
  spaceIds.push(id)
  const trialEndsAt = new Date(Date.now() - trialAgoDays * DAY)
  await prisma.space.create({ data: { id, name: `[QA-purge-${runId}] ${label}` } })
  const ownerIds: string[] = []
  for (let i = 0; i < owners; i++) {
    const uid = randomUUID()
    userIds.push(uid)
    ownerIds.push(uid)
    await prisma.user.create({
      data: { id: uid, email: `qa-purge-${runId}-${uid}@example.invalid` },
    })
    await prisma.spaceMember.create({ data: { spaceId: id, userId: uid, role: 'OWNER' } })
  }
  await prisma.spaceDeckAccess.create({ data: { spaceId: id, deckAppId: DECK, trialEndsAt } })
  if (notice)
    await prisma.trialNoticeLog.createMany({
      data: ownerIds.map((userId) => ({
        spaceId: id,
        deckAppId: DECK,
        kind: 'PURGE_SOON' as const,
        trialEndsAt,
        userId,
        sentAt: new Date(Date.now() - 8 * DAY),
      })),
    })
  return { id, trialEndsAt, ownerIds, name: `[QA-purge-${runId}] ${label}` }
}

// 공고 1 + 지원서 n(각각 첨부 1) + 공고 세션 1 + 고아 세션 1 + 공고 콘텐츠(이미지) + 공간 템플릿(이미지)
async function seedHiring(spaceId: string, apps = 1) {
  const posting = await prisma.hiringPosting.create({
    data: { spaceId, title: '[QA] 공고', status: 'ACTIVE' },
  })
  const files: string[] = []
  const applications: string[] = []
  for (let i = 0; i < apps; i++) {
    const a = await prisma.hiringApplication.create({ data: { spaceId, postingId: posting.id } })
    const filePath = `${spaceId}/migration/${hex64()}/${hex64()}`
    await prisma.hiringApplicationFile.create({
      data: {
        spaceId,
        applicationId: a.id,
        fileName: 'a.pdf',
        filePath,
        mimeType: 'application/pdf',
        sizeBytes: 1,
      },
    })
    files.push(filePath)
    applications.push(a.id)
  }
  const mkSession = async (postingId: string | null) => {
    const sid = randomUUID()
    const fileId = randomUUID()
    const path = `${spaceId}/applications/${sid}/${fileId}.pdf`
    await prisma.hiringUploadSession.create({
      data: {
        id: sid,
        spaceId,
        postingId,
        tokenHash: randomUUID(),
        files: [{ id: fileId, path }],
        expiresAt: new Date(Date.now() + DAY),
      },
    })
    return path
  }
  const sessionPaths = [await mkSession(posting.id), await mkSession(null)]
  const contentImage = `${spaceId}/posting/${randomUUID()}.png`
  await prisma.hiringContent.create({
    data: { spaceId, sourceType: 'POSTING_DETAIL', postingId: posting.id, imagePath: contentImage },
  })
  const templateImage = `${spaceId}/template/${randomUUID()}.png`
  await prisma.hiringDetailTemplate.create({
    data: { spaceId, name: '[QA] 템플릿', imagePath: templateImage },
  })
  // 회사 정보는 공용이라 모집 정리 뒤에도 남아야 한다(showIntro 만 초기화)
  await prisma.companyProfile.create({
    data: { spaceId, companyName: '[QA] 회사', contactEmail: 'qa@example.com', showIntro: false },
  })
  return { posting, applications, files, sessionPaths, contentImage, templateImage }
}

const hiringCounts = async (spaceId: string) => ({
  postings: await prisma.hiringPosting.count({ where: { spaceId } }),
  applications: await prisma.hiringApplication.count({ where: { spaceId } }),
  files: await prisma.hiringApplicationFile.count({ where: { spaceId } }),
  sessions: await prisma.hiringUploadSession.count({ where: { spaceId } }),
  contents: await prisma.hiringContent.count({ where: { spaceId } }),
  templates: await prisma.hiringDetailTemplate.count({ where: { spaceId } }),
})
const ZERO = { postings: 0, applications: 0, files: 0, sessions: 0, contents: 0, templates: 0 }

const ledgerOf = (spaceId: string) =>
  prisma.deckDataPurge.findFirst({ where: { spaceId, deckAppId: DECK } })
const approve = (spaceId: string) =>
  prisma.deckDataPurge.updateMany({
    where: { spaceId, status: 'PENDING_APPROVAL' },
    data: { status: 'APPROVED', approvedBy: 'qa', approvedAt: new Date() },
  })
const removeCalls = () =>
  jest.mocked(removeCleanupFiles).mock.calls.map(([bucket, paths]) => ({ bucket, paths }))
// 이 테스트 공간 하나만 실행 대상이 되도록 후보가 많은 dev DB 에서도 list 에서 찾는다.
const outcomeOf = (r: Awaited<ReturnType<typeof runDeckDataPurge>>, name: string) =>
  r.list?.find((o) => o.spaceName === name)

beforeAll(async () => {
  expect(process.env.DATABASE_URL ?? '').toContain('tumkfkfgzkmisguyaghn')
  // 다른 승인·실행 중 원장이 있으면 executeOne 이 그걸 집어 간다 — 시작 전에 막는다.
  const busy = await prisma.deckDataPurge.count({
    where: { status: { in: ['APPROVED', 'RUNNING'] } },
  })
  if (busy) throw Error('dev DB 에 APPROVED/RUNNING 파기 원장이 있어 테스트를 중단합니다')
  savedProduct = await prisma.billingDeckProduct.findUnique({ where: { id: DECK } })
  await prisma.billingDeckProduct.upsert({
    where: { id: DECK },
    create: {
      id: DECK,
      name: '모집 관리',
      pricingMode: 'SUBSCRIPTION',
      monthlyPrice: 10000,
      isActive: true,
    },
    update: { pricingMode: 'SUBSCRIPTION', isActive: true, paidActivatedAt: null },
  })
})

beforeEach(() => {
  jest.mocked(removeCleanupFiles).mockReset().mockResolvedValue(undefined)
  jest.mocked(listCleanupFiles).mockReset().mockResolvedValue([])
  jest.mocked(sendEmail).mockReset().mockResolvedValue(true)
})

afterAll(async () => {
  try {
    await prisma.deckDataPurge.deleteMany({
      where: { OR: [{ spaceId: { in: spaceIds } }, { createdAt: { gte: startedAt } }] },
    })
    // 다른 dev 후보 공간에 생긴 안내 로그도 이 실행분은 지운다.
    await prisma.trialNoticeLog.deleteMany({
      where: {
        kind: 'PURGE_SOON',
        OR: [{ spaceId: { in: spaceIds } }, { createdAt: { gte: startedAt } }],
      },
    })
    await prisma.hiringFileDeletion.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.hiringUploadCleanup.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.hiringMigrationRecord.deleteMany({ where: { spaceId: { in: spaceIds } } })
    await prisma.hiringDetailTemplate.deleteMany({ where: { id: { in: sampleTemplateIds } } })
    await prisma.space.deleteMany({ where: { id: { in: spaceIds } } }) // 청구·접근·구독·멤버·업무 데이터 Cascade
    await prisma.user.deleteMany({ where: { id: { in: userIds } } })
    if (savedProduct) {
      const { id, createdAt, updatedAt, ...rest } = savedProduct
      void createdAt
      void updatedAt
      await prisma.billingDeckProduct.update({ where: { id }, data: rest })
    } else {
      await prisma.billingDeckProduct.delete({ where: { id: DECK } }).catch(() => undefined)
    }
  } finally {
    await prisma.$disconnect()
  }
})

describe('전체 실행', () => {
  let target: Fixture
  let seeded: Awaited<ReturnType<typeof seedHiring>>
  let other: Fixture
  let otherSeeded: Awaited<ReturnType<typeof seedHiring>>
  let sampleId: string
  let postingRecordId: string
  const sampleImage = `samples/${randomUUID()}.png`
  // beforeEach 가 mock 호출 기록을 비우므로 실행 테스트에서 호출을 붙잡아 둔다.
  let calls: ReturnType<typeof removeCalls> = []
  const pathsOf = (bucket: string) =>
    calls.filter((c) => c.bucket === bucket).flatMap((c) => c.paths)

  beforeAll(async () => {
    target = await makeSpace('대상', { owners: 2 })
    seeded = await seedHiring(target.id, 3)
    other = await makeSpace('다른 공간', { notice: false })
    otherSeeded = await seedHiring(other.id, 1)
    const sample = await prisma.hiringDetailTemplate.create({
      data: { spaceId: null, name: '[QA] 샘플', isSample: true, imagePath: sampleImage },
    })
    sampleId = sample.id
    sampleTemplateIds.push(sample.id)
    await prisma.hiringContent.create({
      data: {
        spaceId: null,
        sourceType: 'DETAIL_TEMPLATE',
        templateId: sample.id,
        imagePath: sampleImage,
      },
    })
    const rec = await prisma.hiringMigrationRecord.create({
      data: {
        sourceRef: `qa-${randomUUID()}`,
        spaceId: target.id,
        sourceSnapshotAt: new Date(),
        transformVersion: 'qa',
        sourceHash: 'h',
        targetModel: 'HiringPosting',
        targetId: seeded.posting.id,
        targetHash: 'h',
        sourceSnapshotEnc: 'enc',
        sourceSnapshotIv: 'iv',
        metadata: { keep: 1 },
      },
    })
    postingRecordId = rec.id
    // 다른 업무 결제 이력(PAID)은 이 업무 파기를 막지 않고, recruiting 의 결제 없는 FAILED 청구도 이력이 아니다.
    const period = {
      periodStart: new Date(Date.now() - 60 * DAY),
      periodEnd: new Date(Date.now() - 30 * DAY),
    }
    await prisma.billingCharge.createMany({
      data: [
        {
          spaceId: target.id,
          orderId: `qa-${randomUUID()}`,
          amount: 11000,
          supplyAmount: 10000,
          vatAmount: 1000,
          status: 'PAID',
          provider: 'toss',
          paymentKey: 'pk-qa',
          breakdown: [{ deckAppId: 'finance', price: 10000, type: 'DECK' }],
          ...period,
        },
        {
          spaceId: target.id,
          orderId: `qa-${randomUUID()}`,
          amount: 11000,
          supplyAmount: 10000,
          vatAmount: 1000,
          status: 'FAILED',
          provider: 'toss',
          paymentKey: null,
          breakdown: [{ deckAppId: DECK, price: 10000, type: 'DECK' }],
          ...period,
        },
      ],
    })
    await prisma.deckInstance
      .createMany({
        data: [{ spaceId: target.id, deckAppId: DECK }],
        skipDuplicates: true,
      })
      .catch(() => undefined) // DeckApp 에 recruiting 이 없는 dev 라면 건너뛴다
    await prisma.spaceSubscription.create({ data: { spaceId: target.id, status: 'ACTIVE' } })
  })

  it('승인 전 실행은 PENDING_APPROVAL 원장만 만들고 아무것도 지우지 않는다', async () => {
    const before = await hiringCounts(target.id)
    const r = await runDeckDataPurge({ purgeEnabled: true })
    expect(r.purge.ran).toBe(false)
    const row = await ledgerOf(target.id)
    expect(row?.status).toBe('PENDING_APPROVAL')
    expect(row?.plannedCounts).toMatchObject({
      postings: 1,
      applications: 3,
      applicationFiles: 3,
      uploadSessions: 2,
    })
    expect(await hiringCounts(target.id)).toEqual(before)
    expect(jest.mocked(removeCleanupFiles)).not.toHaveBeenCalled()
  })

  it('안내를 못 받은 다른 공간(notice_pending)은 원장이 생기지 않는다', async () => {
    expect(await ledgerOf(other.id)).toBeNull()
  })

  it('승인 후 실행하면 대상 공간 업무 데이터만 지우고 DONE 이 된다', async () => {
    await approve(target.id)
    let last
    for (let i = 0; i < 5; i++) {
      last = await runDeckDataPurge({ purgeEnabled: true })
      if ((await ledgerOf(target.id))?.status === 'DONE') break
    }
    expect(last?.purge).toMatchObject({ ran: true, status: 'DONE' })

    const row = await ledgerOf(target.id)
    expect(row?.status).toBe('DONE')
    expect(row?.deletedCounts).toMatchObject({
      postings: 1,
      applications: 3,
      applicationFiles: 3,
      uploadSessions: 2,
      contents: 1,
      detailTemplates: 1,
    })
    expect(await hiringCounts(target.id)).toEqual(ZERO)
    expect(
      await prisma.companyProfile.findUnique({
        where: { spaceId: target.id },
        select: { contactEmail: true, showIntro: true },
      })
    ).toEqual({ contactEmail: 'qa@example.com', showIntro: true })
    calls = removeCalls()
  })

  it('Storage 삭제가 올바른 버킷·경로로 호출되고 원장은 비워진다', async () => {
    expect(pathsOf('hiring-files').sort()).toEqual([...seeded.files, ...seeded.sessionPaths].sort())
    expect(pathsOf('hiring-assets').sort()).toEqual(
      [seeded.contentImage, seeded.templateImage].sort()
    )
    expect(pathsOf('hiring-assets')).not.toContain(sampleImage)
    expect(calls.every((c) => ['hiring-files', 'hiring-assets'].includes(c.bucket))).toBe(true)
    expect(await prisma.hiringFileDeletion.count({ where: { spaceId: target.id } })).toBe(0)
  })

  it('샘플 템플릿(spaceId NULL)과 다른 공간 데이터는 그대로 남는다', async () => {
    expect(await prisma.hiringDetailTemplate.count({ where: { id: sampleId } })).toBe(1)
    expect(await prisma.hiringContent.count({ where: { templateId: sampleId } })).toBe(1)
    expect(await hiringCounts(other.id)).toEqual({
      postings: 1,
      applications: 1,
      files: 1,
      sessions: 2,
      contents: 1,
      templates: 1,
    })
    expect(await prisma.hiringPosting.count({ where: { id: otherSeeded.posting.id } })).toBe(1)
  })

  it('이관 원장 행은 남기고 원본 사본만 비운다', async () => {
    const rec = await prisma.hiringMigrationRecord.findUnique({ where: { id: postingRecordId } })
    expect(rec).not.toBeNull()
    expect(rec?.sourceSnapshotEnc).toBeNull()
    expect(rec?.sourceSnapshotIv).toBeNull()
    expect(rec?.metadata).toMatchObject({ keep: 1, deletedAt: expect.any(String) })
  })

  it('청구·접근 정책·구독·멤버십은 파기 뒤에도 남는다', async () => {
    expect(await prisma.billingCharge.count({ where: { spaceId: target.id } })).toBe(2)
    expect(
      await prisma.spaceDeckAccess.count({ where: { spaceId: target.id, deckAppId: DECK } })
    ).toBe(1)
    expect(await prisma.spaceSubscription.count({ where: { spaceId: target.id } })).toBe(1)
    expect(await prisma.spaceMember.count({ where: { spaceId: target.id } })).toBe(2)
    expect(await prisma.space.count({ where: { id: target.id } })).toBe(1)
  })
})

describe('판정', () => {
  it('dryRun 은 사유 목록을 돌려주고 원장·삭제를 만들지 않는다', async () => {
    const ok = await makeSpace('dry 대상')
    const noNotice = await makeSpace('dry 안내없음', { notice: false })
    await seedHiring(ok.id)
    const r = await runDeckDataPurge({ dryRun: true, purgeEnabled: true, noticeEnabled: true })
    expect(outcomeOf(r, ok.name)).toMatchObject({ result: 'eligible', planned: { postings: 1 } })
    expect(outcomeOf(r, noNotice.name)?.result).toBe('notice_pending')
    expect(
      await prisma.deckDataPurge.count({ where: { spaceId: { in: [ok.id, noNotice.id] } } })
    ).toBe(0)
    expect(await prisma.trialNoticeLog.count({ where: { spaceId: noNotice.id } })).toBe(0)
    expect(jest.mocked(sendEmail)).not.toHaveBeenCalled()
    expect((await hiringCounts(ok.id)).postings).toBe(1)
  })

  it('PENDING 청구가 있으면 승인된 원장도 SKIPPED(charge_pending)로 끝나고 아무것도 지우지 않는다', async () => {
    const s = await makeSpace('pending 청구')
    await seedHiring(s.id)
    await prisma.billingCharge.create({
      data: {
        spaceId: s.id,
        orderId: `qa-${randomUUID()}`,
        amount: 11000,
        supplyAmount: 10000,
        vatAmount: 1000,
        status: 'PENDING',
        provider: 'toss',
        breakdown: [{ deckAppId: DECK, price: 10000, type: 'DECK' }],
        periodStart: new Date(),
        periodEnd: new Date(Date.now() + 30 * DAY),
      },
    })
    await prisma.deckDataPurge.create({
      data: {
        spaceId: s.id,
        deckAppId: DECK,
        trialEndsAt: s.trialEndsAt,
        eligibleAt: purgeEligibleAt(s.trialEndsAt),
        status: 'APPROVED',
        plannedCounts: {},
        approvedBy: 'qa',
        approvedAt: new Date(),
      },
    })
    const before = await hiringCounts(s.id)
    const r = await runDeckDataPurge({ purgeEnabled: true })
    expect(r.purge).toMatchObject({ ran: true, status: 'SKIPPED' })
    const row = await ledgerOf(s.id)
    expect(row).toMatchObject({ status: 'SKIPPED', skipReason: 'charge_pending' })
    expect(await hiringCounts(s.id)).toEqual(before)
    expect(jest.mocked(removeCleanupFiles)).not.toHaveBeenCalled()
  })

  it('이 업무가 들어간 PAID 청구가 있으면 paid_before 로 판정되고 원장이 생기지 않는다', async () => {
    const s = await makeSpace('결제 이력')
    await prisma.billingCharge.create({
      data: {
        spaceId: s.id,
        orderId: `qa-${randomUUID()}`,
        amount: 11000,
        supplyAmount: 10000,
        vatAmount: 1000,
        status: 'PAID',
        provider: 'toss',
        paymentKey: 'pk-qa',
        breakdown: [{ deckAppId: DECK, price: 10000, type: 'DECK' }],
        periodStart: new Date(Date.now() - 60 * DAY),
        periodEnd: new Date(Date.now() - 30 * DAY),
      },
    })
    const r = await runDeckDataPurge({ dryRun: true })
    expect(outcomeOf(r, s.name)?.result).toBe('paid_before')
    await runDeckDataPurge({ purgeEnabled: true })
    expect(await ledgerOf(s.id)).toBeNull()
  })

  it('안내 미발송이면 notice_pending 이고, noticeEnabled 꺼짐이면 안내 로그·메일이 없다', async () => {
    const s = await makeSpace('안내 전', { notice: false })
    const off = await runDeckDataPurge({ dryRun: true })
    expect(outcomeOf(off, s.name)?.result).toBe('notice_pending')
    await runDeckDataPurge({ purgeEnabled: true, noticeEnabled: false })
    expect(await prisma.trialNoticeLog.count({ where: { spaceId: s.id } })).toBe(0)
    expect(await ledgerOf(s.id)).toBeNull()
    expect(jest.mocked(sendEmail)).not.toHaveBeenCalled()
  })

  it('noticeEnabled 켜짐이면 OWNER 마다 안내를 보내 기록하지만 7일이 안 지나 원장은 만들지 않는다', async () => {
    const s = await makeSpace('안내 발송', { notice: false, owners: 2 })
    await runDeckDataPurge({ purgeEnabled: true, noticeEnabled: true })
    const logs = await prisma.trialNoticeLog.findMany({ where: { spaceId: s.id } })
    expect(logs).toHaveLength(2)
    expect(logs.every((l) => l.kind === 'PURGE_SOON' && l.sentAt !== null)).toBe(true)
    const owners = await prisma.user.findMany({
      where: { id: { in: s.ownerIds } },
      select: { email: true },
    })
    const sentTo = jest.mocked(sendEmail).mock.calls.map(([m]) => String(m.to))
    for (const o of owners) expect(sentTo.filter((t) => t === o.email)).toHaveLength(1)
    expect(await ledgerOf(s.id)).toBeNull()
  })
})

describe('구독 청구 잠금', () => {
  it('RUNNING 원장이 있는 공간에서는 isPurgeRunning 이 true, 없으면 false 다', async () => {
    const s = await makeSpace('잠금')
    const check = () => prisma.$transaction((tx) => isPurgeRunning(tx, s.id))
    expect(await check()).toBe(false)
    await prisma.deckDataPurge.create({
      data: {
        spaceId: s.id,
        deckAppId: DECK,
        trialEndsAt: s.trialEndsAt,
        eligibleAt: purgeEligibleAt(s.trialEndsAt),
        status: 'RUNNING',
        plannedCounts: {},
        startedAt: new Date(),
      },
    })
    expect(await check()).toBe(true)
    await prisma.deckDataPurge.updateMany({ where: { spaceId: s.id }, data: { status: 'DONE' } })
    expect(await check()).toBe(false)
  })
  // createOrReclaimCharge 는 비공개 함수이고 호출 경로(startSubscription 등)가 결제수단·PG 를 요구해
  // 여기서는 가드의 판정 함수(isPurgeRunning)까지만 검증한다. 409 변환은 subscription-service 의 한 줄이다.
})

describe('공간 밖 경로', () => {
  it('샘플 복사본 등 samples/ 경로는 Storage 삭제·원장에 기록하지 않는다', async () => {
    const s = await makeSpace('샘플 경로')
    const seeded = await seedHiring(s.id, 1)
    const sampleImg = `samples/${randomUUID()}/x.png`
    await prisma.hiringContent.create({
      data: {
        spaceId: s.id,
        sourceType: 'POSTING_DETAIL',
        postingId: seeded.posting.id,
        imagePath: sampleImg,
      },
    })
    await prisma.hiringDetailTemplate.create({
      data: { spaceId: s.id, name: '[QA] 복사 템플릿', imagePath: sampleImg },
    })
    await runDeckDataPurge({ purgeEnabled: true })
    await approve(s.id)
    const r = await runDeckDataPurge({ purgeEnabled: true })
    expect(r.purge).toMatchObject({ status: 'DONE' })
    const all = removeCalls().flatMap((c) => c.paths)
    expect(all).toContain(seeded.contentImage)
    expect(all.some((p) => p.startsWith('samples/'))).toBe(false)
    expect(await hiringCounts(s.id)).toEqual(ZERO)
  })
})

describe('재개', () => {
  it('시간 예산이 바닥나 RUNNING 으로 멈춘 뒤 다시 실행하면 이어서 DONE 이 된다', async () => {
    const s = await makeSpace('예산 소진')
    await seedHiring(s.id, 2)
    await runDeckDataPurge({ purgeEnabled: true }) // 원장 생성
    await approve(s.id)
    const first = await runDeckDataPurge({ purgeEnabled: true, budgetMs: -1 })
    expect(first.purge).toMatchObject({ ran: true, status: 'RUNNING' })
    expect((await ledgerOf(s.id))?.status).toBe('RUNNING')
    expect((await hiringCounts(s.id)).postings).toBe(1) // 아직 아무것도 안 지움
    const second = await runDeckDataPurge({ purgeEnabled: true })
    expect(second.purge).toMatchObject({ ran: true, status: 'DONE' })
    expect(await hiringCounts(s.id)).toEqual(ZERO)
  })

  it('Storage 전수 확인이 실패해 RUNNING+lastError 로 남은 뒤 다시 실행하면 DONE 이 되고 건수가 이어 누적된다', async () => {
    const s = await makeSpace('스토리지 실패')
    await seedHiring(s.id, 2)
    await runDeckDataPurge({ purgeEnabled: true })
    await approve(s.id)
    jest.mocked(listCleanupFiles).mockRejectedValue(Error('storage down'))
    const first = await runDeckDataPurge({ purgeEnabled: true })
    expect(first.purge).toMatchObject({ status: 'RUNNING', lastError: 'storage_failed' })
    const mid = await ledgerOf(s.id)
    expect(mid).toMatchObject({ status: 'RUNNING', lastError: 'storage_failed' })
    expect(await hiringCounts(s.id)).toEqual(ZERO) // DB 는 이미 비었다
    jest.mocked(listCleanupFiles).mockResolvedValue([])
    const second = await runDeckDataPurge({ purgeEnabled: true })
    expect(second.purge).toMatchObject({ status: 'DONE' })
    const done = await ledgerOf(s.id)
    expect(done?.status).toBe('DONE')
    expect(done?.lastError).toBeNull()
    expect(done?.deletedCounts).toMatchObject({ postings: 1, applications: 2, applicationFiles: 2 })
    expect(await hiringCounts(s.id)).toEqual(ZERO)
  })
})
