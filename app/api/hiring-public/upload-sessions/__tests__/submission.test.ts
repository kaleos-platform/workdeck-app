/** @jest-environment node */
import { NextRequest } from 'next/server'
import { POST as initiate } from '../route'
import { POST as complete } from '../complete/route'
import { prisma } from '@/lib/prisma'
import { inspectApplicantUpload, createApplicantUploadUrl } from '@/lib/hiring/storage'
import { submissionHash } from '@/lib/hiring/upload-protocol'
import { queueApplicantReceipt } from '@/lib/hiring/mail'

jest.mock('@/lib/prisma', () => ({
  prisma: {
    hiringPosting: { findUnique: jest.fn() },
    hiringUploadSession: {
      findFirst: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    hiringApplication: {
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  },
}))
jest.mock('@/lib/api-helpers', () => ({
  errorResponse: (message: string, status: number) => Response.json({ message }, { status }),
}))
jest.mock('@/lib/hiring/applications', () => ({ checkRateLimit: () => true }))
const mockWithdrawn = { owner: false }
jest.mock('@/lib/account/withdrawn', () => ({
  isSpaceOwnerWithdrawing: async () => mockWithdrawn.owner,
}))
jest.mock('@/lib/hiring/mail', () => ({ queueApplicantReceipt: jest.fn() }))
jest.mock('@/lib/hiring/public-request', () => ({ publicRequestKey: () => 'qa' }))
jest.mock('@/lib/hiring/pii', () => ({
  buildApplicationPii: (entries: unknown[]) => ({ columns: {}, sanitizedEntries: entries }),
}))
jest.mock('@/lib/hiring/storage', () => ({
  ALLOWED_APPLICANT_MIME: new Set(['application/pdf']),
  extFromMime: () => 'pdf',
  createApplicantUploadUrl: jest.fn(),
  inspectApplicantUpload: jest.fn(),
}))
const sessionId = '00000000-0000-4000-8000-000000000001'
const fileId = '00000000-0000-4000-8000-000000000002'
const token = 'a'.repeat(64)
const file = {
  fieldKey: 'resume',
  fileName: '합성.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 12 * 1024 * 1024,
}
const stored = { ...file, id: fileId, path: `space/applications/${sessionId}/${fileId}.pdf` }
const payload = {
  postingUuid: 'qa-post',
  fileFieldKeys: [],
  entries: [
    { key: 'name', type: 'string', value: '합성' },
    { key: 'phone', type: 'phone', value: '01012345678' },
  ],
  privacyAgreed: true as const,
  uploadSessionId: sessionId,
  uploadToken: token,
}
function request(body: unknown) {
  return new NextRequest('http://localhost/api/hiring-public/upload-sessions', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
}
function session(extra = {}) {
  return {
    id: sessionId,
    postingId: 'post',
    spaceId: 'space',
    files: [stored],
    expiresAt: new Date(Date.now() + 60000),
    completedAt: null,
    ...extra,
  }
}
beforeEach(() => {
  jest.resetAllMocks()
  ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
    id: 'post',
    uuid: 'qa-post',
    spaceId: 'space',
    status: 'ACTIVE',
    positions: [],
    stores: [],
    applicationEntries: [
      {
        key: 'resume',
        type: 'file',
        label: '이력서',
        required: true,
        maxFileCount: 3,
        maxFileSize: 20 * 1024 * 1024,
      },
    ],
  })
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(session())
  ;(prisma.hiringUploadSession.count as jest.Mock).mockResolvedValue(0)
  ;(prisma.hiringUploadSession.updateMany as jest.Mock).mockResolvedValue({ count: 1 })
  ;(prisma.hiringApplication.count as jest.Mock).mockResolvedValue(0)
  ;(prisma.hiringApplication.create as jest.Mock).mockResolvedValue({
    id: sessionId,
    uuid: 'result',
  })
  ;(prisma.$queryRaw as jest.Mock).mockResolvedValue([{ status: 'ACTIVE', closingDate: null }])
  ;(prisma.$transaction as jest.Mock).mockImplementation((fn) => fn(prisma))
  ;(createApplicantUploadUrl as jest.Mock).mockResolvedValue('https://storage.example/signed')
  ;(inspectApplicantUpload as jest.Mock).mockResolvedValue({
    sizeBytes: file.sizeBytes,
    mimeType: file.mimeType,
  })
})
it.each(['position', 'store'])(
  '잘못 연결된 다른 고객의 %s로 지원을 완료하지 않는다',
  async (kind) => {
    ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
      id: 'post',
      uuid: 'qa-post',
      spaceId: 'space',
      status: 'ACTIVE',
      applicationEntries: [],
      positions: [{ id: 'foreign-position', spaceId: 'other' }],
      stores: [{ storeId: 'foreign-store', store: { spaceId: 'other' } }],
    })
    ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(session({ files: [] }))
    const selection =
      kind === 'position'
        ? { postingPositionId: 'foreign-position' }
        : { storeIds: ['foreign-store'] }
    const result = await complete(request({ ...payload, ...selection }))
    expect(result.status).toBe(400)
    expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
  }
)

it('같은 고객의 정상 근무지와 직무는 지원을 완료한다', async () => {
  ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
    id: 'post',
    uuid: 'qa-post',
    spaceId: 'space',
    status: 'ACTIVE',
    applicationEntries: [],
    positions: [{ id: 'own-position', spaceId: 'space' }],
    stores: [{ storeId: 'own-store', store: { spaceId: 'space' } }],
  })
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(session({ files: [] }))
  const result = await complete(
    request({ ...payload, postingPositionId: 'own-position', storeIds: ['own-store'] })
  )
  expect(result.status).toBe(201)
})
it('제출 준비 응답에 HttpOnly 복구 쿠키를 설정한다', async () => {
  ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
    id: 'post',
    spaceId: 'space',
    status: 'ACTIVE',
    closingDate: null,
    applicationEntries: [],
  })
  const res = await initiate(request({ postingUuid: 'qa-post', files: [] }))
  const body = await res.json()
  const cookie = res.cookies.get(`wd-recovery-${body.uploadSessionId}`)
  expect(cookie?.httpOnly).toBe(true)
  expect(cookie?.sameSite).toBe('strict')
  expect(cookie?.path).toBe(`/api/hiring-public/upload-sessions/recover/${body.uploadSessionId}`)
  expect(cookie?.value).toBe(body.uploadToken)
})
it('첨부가 없는 지원서도 빈 세션을 생성하고 완료한다', async () => {
  ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
    id: 'post',
    uuid: 'qa-post',
    spaceId: 'space',
    status: 'ACTIVE',
    positions: [],
    stores: [],
    applicationEntries: [],
  })
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(session({ files: [] }))
  expect((await initiate(request({ postingUuid: 'qa-post', files: [] }))).status).toBe(201)
  expect((await complete(request(payload))).status).toBe(201)
  expect(inspectApplicantUpload).not.toHaveBeenCalled()
})
it('제출 세션이 없을 때 파일 선택을 요구하지 않고 다시 제출을 안내한다', async () => {
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(null)
  const result = await complete(request(payload))
  expect(result.status).toBe(410)
  expect(await result.json()).toEqual({
    message: '지원서 제출 준비가 만료되었습니다. 다시 제출해 주세요',
  })
})
it('첨부 없는 지원도 준비 요청이 몰리면 지원 요청 제한을 안내한다', async () => {
  ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
    id: 'post',
    uuid: 'qa-post',
    spaceId: 'space',
    status: 'ACTIVE',
    applicationEntries: [],
  })
  ;(prisma.hiringUploadSession.count as jest.Mock).mockResolvedValue(120)
  const result = await initiate(request({ postingUuid: 'qa-post', files: [] }))
  expect(result.status).toBe(429)
  expect(await result.json()).toEqual({
    message: '지원 요청이 몰리고 있습니다. 잠시 후 다시 시도해 주세요',
  })
})
it('12MiB 파일은 서버 경로와 해시 토큰으로 직접 업로드 세션을 만든다', async () => {
  const response = await initiate(request({ postingUuid: 'qa-post', files: [file] }))
  expect(response.status).toBe(201)
  const body = await response.json()
  const data = (prisma.hiringUploadSession.create as jest.Mock).mock.calls[0][0].data
  expect(data.tokenHash).not.toBe(body.uploadToken)
  expect(data.files[0].path).toMatch(/^space\/applications\//)
  expect(body.uploadToken).toHaveLength(64)
})
it.each([
  [{ ...file, sizeBytes: 21 * 1024 * 1024 }],
  [{ ...file, fieldKey: 'foreign' }],
  [{ ...file, mimeType: 'text/html' }],
])('허용되지 않은 첨부는 서명 전에 차단한다', async (invalid) => {
  expect((await initiate(request({ postingUuid: 'qa-post', files: [invalid] }))).status).toBe(400)
  expect(createApplicantUploadUrl).not.toHaveBeenCalled()
})
it('완료 시 객체를 확인하고 세션과 첨부를 한 트랜잭션에 저장한다', async () => {
  expect((await complete(request(payload))).status).toBe(201)
  expect(inspectApplicantUpload).toHaveBeenCalledWith(stored.path)
  expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  const data = (prisma.hiringApplication.create as jest.Mock).mock.calls[0][0].data
  expect(data.files.create[0]).toMatchObject({ id: fileId, filePath: stored.path })
  expect(data.applicationEntries).toContainEqual({
    key: 'resume',
    type: 'file',
    label: '이력서',
    value: ['합성.pdf'],
    fileIds: [fileId],
  })
  expect(prisma.hiringUploadSession.update).toHaveBeenCalledWith(
    expect.objectContaining({ data: expect.objectContaining({ applicationId: sessionId }) })
  )
  expect(queueApplicantReceipt).toHaveBeenCalledWith(sessionId)
})
it.each([null, session({ expiresAt: new Date(0) }), session({ postingId: null })])(
  '없는 권한·만료·삭제된 공고는 저장하지 않는다',
  async (value) => {
    ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(value)
    expect((await complete(request(payload))).status).toBe(410)
    expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
  }
)
it.each([
  { sizeBytes: 1, mimeType: file.mimeType },
  { sizeBytes: file.sizeBytes, mimeType: 'text/html' },
])('실제 객체가 선언과 다르면 저장하지 않는다', async (metadata) => {
  ;(inspectApplicantUpload as jest.Mock).mockResolvedValue(metadata)
  expect((await complete(request(payload))).status).toBe(400)
  expect(prisma.$transaction).not.toHaveBeenCalled()
})
it('업로드가 없으면 재시도 가능한 오류로 남긴다', async () => {
  ;(inspectApplicantUpload as jest.Mock).mockRejectedValue(Error('missing'))
  expect((await complete(request(payload))).status).toBe(409)
  expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
})
it('응답 유실 뒤 만료되어도 같은 완료 결과를 반환한다', async () => {
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(
    session({
      expiresAt: new Date(0),
      completedAt: new Date(),
      requestHash: submissionHash(payload),
      applicationId: sessionId,
    })
  )
  ;(prisma.hiringApplication.findFirst as jest.Mock).mockResolvedValue({ uuid: 'original' })
  const response = await complete(request(payload))
  expect(response.status).toBe(201)
  expect(await response.json()).toEqual({ uuid: 'original' })
  expect(prisma.$transaction).not.toHaveBeenCalled()
})
it('완료된 첨부로 다른 지원서를 만들 수 없다', async () => {
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(
    session({ completedAt: new Date(), requestHash: 'different', applicationId: sessionId })
  )
  expect((await complete(request(payload))).status).toBe(409)
  expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
})
it('동시 완료 claim을 놓쳐도 먼저 저장된 같은 지원서를 반환한다', async () => {
  ;(prisma.hiringUploadSession.updateMany as jest.Mock).mockResolvedValue({ count: 0 })
  ;(prisma.hiringUploadSession.findUnique as jest.Mock).mockResolvedValue(
    session({
      completedAt: new Date(),
      requestHash: submissionHash(payload),
      applicationId: sessionId,
    })
  )
  ;(prisma.hiringApplication.findUniqueOrThrow as jest.Mock).mockResolvedValue({ uuid: 'original' })
  expect(await (await complete(request(payload))).json()).toEqual({ uuid: 'original' })
  expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
  // 재시도 응답 재생은 접수 메일을 다시 보내지 않는다
  expect(queueApplicantReceipt).not.toHaveBeenCalled()
})

it('마감일이 지난 공고에는 업로드 URL이나 제출을 허용하지 않는다', async () => {
  jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue({
    id: 'post',
    uuid: 'qa-post',
    spaceId: 'space',
    status: 'ACTIVE',
    closingDate: new Date('2023-11-30'),
  } as never)
  expect((await initiate(request({ postingUuid: 'qa-post', files: [file] }))).status).toBe(404)
  expect((await complete(request(payload))).status).toBe(410)
  expect(createApplicantUploadUrl).not.toHaveBeenCalled()
  expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
})

it('공고 마감 직전에 완료된 동일 요청은 마감 후에도 원래 결과를 반환한다', async () => {
  jest
    .mocked(prisma.hiringUploadSession.findFirst)
    .mockResolvedValueOnce(session() as never)
    .mockResolvedValueOnce(
      session({
        completedAt: new Date(),
        requestHash: submissionHash(payload),
        applicationId: sessionId,
      }) as never
    )
  jest
    .mocked(prisma.hiringPosting.findUnique)
    .mockResolvedValue({ id: 'post', uuid: 'qa-post', spaceId: 'space', status: 'CLOSED' } as never)
  jest.mocked(prisma.hiringApplication.findFirst).mockResolvedValue({ uuid: 'original' } as never)
  const response = await complete(request(payload))
  expect(response.status).toBe(201)
  expect(await response.json()).toEqual({ uuid: 'original' })
})

it.each(['posting', 'count'])(
  '준비 중 %s DB 조회 오류는 안전한 503 JSON을 반환한다',
  async (query) => {
    if (query === 'posting')
      jest.mocked(prisma.hiringPosting.findUnique).mockRejectedValue(Error('secret-db-detail'))
    else jest.mocked(prisma.hiringUploadSession.count).mockRejectedValue(Error('secret-db-detail'))
    const response = await initiate(request({ postingUuid: 'qa-post', files: [file] }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      message: '지원서 제출을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요',
    })
    expect(prisma.hiringUploadSession.create).not.toHaveBeenCalled()
  }
)

it.each([
  'session',
  'posting',
  'completed application',
  'closed posting session',
  'closed posting application',
])('완료 중 %s DB 조회 오류는 안전한 503 JSON을 반환한다', async (query) => {
  const completed = session({
    completedAt: new Date(),
    requestHash: submissionHash(payload),
    applicationId: sessionId,
  })
  if (query === 'session')
    jest.mocked(prisma.hiringUploadSession.findFirst).mockRejectedValue(Error('secret-db-detail'))
  if (query === 'posting')
    jest.mocked(prisma.hiringPosting.findUnique).mockRejectedValue(Error('secret-db-detail'))
  if (query === 'completed application') {
    jest.mocked(prisma.hiringUploadSession.findFirst).mockResolvedValue(completed as never)
    jest.mocked(prisma.hiringApplication.findFirst).mockRejectedValue(Error('secret-db-detail'))
  }
  if (query.startsWith('closed posting')) {
    jest.mocked(prisma.hiringPosting.findUnique).mockResolvedValue({ status: 'CLOSED' } as never)
    if (query === 'closed posting session')
      jest
        .mocked(prisma.hiringUploadSession.findFirst)
        .mockResolvedValueOnce(session() as never)
        .mockRejectedValueOnce(Error('secret-db-detail'))
    else {
      jest
        .mocked(prisma.hiringUploadSession.findFirst)
        .mockResolvedValueOnce(session() as never)
        .mockResolvedValueOnce(completed as never)
      jest.mocked(prisma.hiringApplication.findFirst).mockRejectedValue(Error('secret-db-detail'))
    }
  }
  const response = await complete(request(payload))
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({
    message: '지원서 제출 결과를 확인하지 못했습니다. 잠시 후 같은 내용으로 다시 제출하세요',
  })
  expect(prisma.hiringApplication.create).not.toHaveBeenCalled()
})

it.each([
  [
    '준비',
    initiate,
    { postingUuid: 'qa-post', files: [file] },
    'hiring upload session prepare failed',
  ],
  ['완료', complete, payload, 'hiring upload session complete failed'],
] as const)(
  '%s 조회 오류는 민감 정보 없이 고정 로그를 기록한다',
  async (_stage, handler, body, message) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      if (_stage === '준비')
        jest.mocked(prisma.hiringPosting.findUnique).mockRejectedValue(Error('secret-db-detail'))
      else
        jest
          .mocked(prisma.hiringUploadSession.findFirst)
          .mockRejectedValue(Error('secret-db-detail'))
      await handler(request(body))
      expect(log.mock.calls).toEqual([[message]])
    } finally {
      log.mockRestore()
    }
  }
)
it('소유자 전원이 탈퇴 신청한 공간은 제출 준비·완료 모두 거절한다', async () => {
  ;(prisma.hiringPosting.findUnique as jest.Mock).mockResolvedValue({
    id: 'post',
    uuid: 'qa-post',
    spaceId: 'space',
    status: 'ACTIVE',
    positions: [],
    stores: [],
    applicationEntries: [],
  })
  ;(prisma.hiringUploadSession.findFirst as jest.Mock).mockResolvedValue(session({ files: [] }))
  mockWithdrawn.owner = true
  try {
    expect((await initiate(request({ postingUuid: 'qa-post', files: [] }))).status).toBe(404)
    expect((await complete(request(payload))).status).toBe(410)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  } finally {
    mockWithdrawn.owner = false
  }
})
