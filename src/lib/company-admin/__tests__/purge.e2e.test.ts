/** @jest-environment node */
/**
 * 실 DB·실 Storage — 파기 직전에 발급한 업로드 URL 로 1차 sweep 뒤에 올린 파일을 2차 sweep 이 지우는지,
 * 열람 기록은 남는지 두 경로(미구독 파기·계정 삭제)에서 확인한다. dev 전용: DB URL·service role 이 없으면 skip.
 */
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { prisma } from '@/lib/prisma'
import { createDeletionJob, executeUserDeletion } from '@/lib/account/delete-user'
import { runCompanyFileCleanup } from '../cleanup'
import { purgeCompanyAdminBatch, sweepPurgedSpace } from '../purge'
import { drainCompanyDocuments } from '../rollback'
import { COMPANY_FILES_BUCKET, createDocumentUploadUrl } from '../storage'

// 롤백 재개 테스트에서만 켜는 실패 주입 — 켜진 뒤 두 번째 원장 기록에서 throw.
const failing = { on: false, calls: 0 }
jest.mock('../ledger', () => {
  const actual = jest.requireActual('../ledger')
  return {
    ...actual,
    recordFileDeletion: (...args: Parameters<typeof actual.recordFileDeletion>) => {
      if (failing.on && ++failing.calls === 2) throw new Error('forced')
      return actual.recordFileDeletion(...args)
    },
  }
})

const RUN =
  !!(process.env.DIRECT_URL || process.env.DATABASE_URL) &&
  !!process.env.SUPABASE_SERVICE_ROLE_KEY &&
  !!process.env.NEXT_PUBLIC_SUPABASE_URL
const d = RUN ? describe : describe.skip

const pdf = () => new Blob(['%PDF-1.4 e2e'], { type: 'application/pdf' })
const bucket = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  }).storage.from(COMPANY_FILES_BUCKET)
const exists = async (path: string) => !!(await bucket().info(path)).data

/** 사용자·Space·서류 1건(파일 포함)과 파기 직전의 업로드 URL 을 만든다. */
async function setup() {
  const userId = randomUUID()
  const spaceId = `e2e-ca-${randomUUID()}`
  await prisma.user.create({ data: { id: userId, email: `e2e-ca-${userId}@example.test` } })
  await prisma.space.create({ data: { id: spaceId, name: 'e2e 회사 관리' } })
  await prisma.spaceMember.create({ data: { spaceId, userId, role: 'OWNER' } })
  const kept = `${spaceId}/documents/${randomUUID()}.pdf`
  await bucket().upload(kept, pdf(), { contentType: 'application/pdf' })
  const doc = await prisma.companyDocument.create({
    data: {
      spaceId,
      kind: 'BUSINESS_REGISTRATION',
      title: 'e2e',
      storagePath: kept,
      fileName: 'a.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 12,
      uploadedById: userId,
      status: 'ACTIVE',
    },
  })
  await prisma.companyDocumentAccessLog.create({
    data: { spaceId, userId, documentId: doc.id, action: 'VIEW' },
  })
  const late = `${spaceId}/documents/${randomUUID()}.pdf`
  const { token } = await createDocumentUploadUrl(late)
  return { userId, spaceId, kept, late, token }
}

/** 예약 행을 지금 처리되게 당기고 정리 cron 을 돌린다. 지운 회차는 행을 남기고, 다음 회차에 비었음을 확인해 지운다. */
async function runSecondSweep(spaceId: string, path: string) {
  const rows = await prisma.companyFileDeletion.updateMany({
    where: { spaceId, sweepPrefix: true },
    data: { claimableAt: new Date(Date.now() - 1000) },
  })
  expect(rows.count).toBe(1)
  await runCompanyFileCleanup()
  expect(await exists(path)).toBe(false)
  expect(await prisma.companyFileDeletion.count({ where: { spaceId } })).toBe(1)
  await runCompanyFileCleanup()
}

d('회사 관리 파기 — 업로드 URL 부활·열람 기록 보존 (실 DB·Storage)', () => {
  const made: { userId: string; spaceId: string }[] = []

  afterAll(async () => {
    for (const { userId, spaceId } of made) {
      await prisma.companyFileDeletion.deleteMany({ where: { spaceId } })
      await prisma.companyDocumentAccessLog.deleteMany({ where: { spaceId } })
      await prisma.companyDocument.deleteMany({ where: { spaceId } })
      await prisma.accountDeletionJob.deleteMany({ where: { userId } })
      await prisma.adminAuditLog.deleteMany({ where: { targetType: 'user', targetId: userId } })
      await prisma.space.deleteMany({ where: { id: spaceId } })
      await prisma.user.deleteMany({ where: { id: userId } })
      const { data } = await bucket().list(`${spaceId}/documents`)
      if (data?.length) await bucket().remove(data.map((f) => `${spaceId}/documents/${f.name}`))
    }
    await prisma.$disconnect()
  })

  it('미구독 파기: 1차 sweep 뒤 옛 URL 로 올린 파일을 2차 sweep 이 지운다', async () => {
    const s = await setup()
    made.push(s)
    await prisma.$transaction((tx) => purgeCompanyAdminBatch(tx, s.spaceId))
    await sweepPurgedSpace(s.spaceId)
    expect(await exists(s.kept)).toBe(false)

    const { error } = await bucket().uploadToSignedUrl(s.late, s.token, pdf(), {
      contentType: 'application/pdf',
    })
    expect(error).toBeNull()
    expect(await exists(s.late)).toBe(true)

    await runSecondSweep(s.spaceId, s.late)
    expect(await prisma.companyFileDeletion.count({ where: { spaceId: s.spaceId } })).toBe(0)
    expect(await prisma.companyDocumentAccessLog.count({ where: { spaceId: s.spaceId } })).toBe(1)
  })

  it('계정 삭제: Space 삭제 뒤 옛 URL 로 올린 파일을 2차 sweep 이 지운다', async () => {
    const s = await setup()
    made.push(s)
    const jobId = (await createDeletionJob(s.userId, 'e2e-operator', 'ADMIN_DELETE')).id
    let r = await executeUserDeletion(jobId)
    for (let i = 0; i < 3 && r.status !== 'DONE'; i++) r = await executeUserDeletion(jobId)
    expect(r).toEqual({ status: 'DONE', soloSpaceIds: [s.spaceId] })
    expect(await prisma.space.count({ where: { id: s.spaceId } })).toBe(0)
    expect(await exists(s.kept)).toBe(false)

    const { error } = await bucket().uploadToSignedUrl(s.late, s.token, pdf(), {
      contentType: 'application/pdf',
    })
    expect(error).toBeNull()

    await runSecondSweep(s.spaceId, s.late)
    expect(await prisma.companyFileDeletion.count({ where: { spaceId: s.spaceId } })).toBe(0)
    expect(await prisma.companyDocumentAccessLog.count({ where: { spaceId: s.spaceId } })).toBe(1)
  })

  it('롤백 R3: 두 번째 Space 에서 실패해도 다시 실행하면 이어서 끝난다', async () => {
    const a = await setup()
    const b = await setup()
    made.push(a, b)
    const mine = { spaceId: { in: [a.spaceId, b.spaceId] } }
    failing.on = true
    // ponytail: dev DB 전체를 대상으로 하는 스크립트라 다른 서류 행이 있으면 실패 지점이 달라진다 — 두 Space 만 센다.
    await expect(drainCompanyDocuments(true)).rejects.toThrow('forced')
    failing.on = false
    expect(await prisma.companyDocument.count({ where: mine })).toBe(1)

    await drainCompanyDocuments(true)
    expect(await prisma.companyDocument.count({ where: mine })).toBe(0)
    await runCompanyFileCleanup()
    expect(await exists(a.kept)).toBe(false)
    expect(await exists(b.kept)).toBe(false)
    expect(await prisma.companyDocumentAccessLog.count({ where: mine })).toBe(2)
  })
})
