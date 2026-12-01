/** @jest-environment node */
const findInstall = jest.fn()
const resolveMember = jest.fn()
const findUser = jest.fn()
const getTotp = jest.fn()

jest.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => findUser(...a) } },
}))
jest.mock('@/lib/slack/tenant', () => ({
  findTeamInstallationForSpace: (...a: unknown[]) => findInstall(...a),
}))
jest.mock('@/lib/slack/member-link', () => ({
  resolveSlackMember: (...a: unknown[]) => resolveMember(...a),
}))
jest.mock('@/lib/slack/token-crypto', () => ({ decryptBotToken: () => 'tok' }))
jest.mock('@/lib/slack/send-notification', () => ({ OPS_SPACE_ID: 'ops' }))
jest.mock('@/lib/admin/mfa-status', () => ({
  getVerifiedTotpUserIds: (...a: unknown[]) => getTotp(...a),
}))

import { authorizeOpsOperator } from '../ops-operator-guard'

const channelAllowed = jest.fn()
const run = (over: Record<string, unknown> = {}) =>
  authorizeOpsOperator({
    teamId: 'T1',
    channelId: 'C1',
    slackUserId: 'U1',
    permission: 'LEADS',
    verb: '발송',
    channelAllowed,
    ...over,
  })

beforeEach(() => {
  jest.clearAllMocks()
  findInstall.mockResolvedValue({ teamId: 'T1', botToken: 'b', botTokenIv: 'i' })
  channelAllowed.mockReturnValue(true)
  resolveMember.mockResolvedValue({ userId: 'u1', role: 'ADMIN' })
  findUser.mockResolvedValue({ platformRole: 'OPERATOR', adminPermissions: ['LEADS'] })
  getTotp.mockResolvedValue(new Set(['u1']))
})

it('통과', async () => {
  expect(await run()).toEqual({ userId: 'u1' })
  expect(findInstall).toHaveBeenCalledWith('ops', 'T1')
})
it('다른 team → 조용히 무시', async () => {
  findInstall.mockResolvedValue(null)
  expect(await run()).toBeNull()
})
it('허용 채널이 아니면 조용히 무시', async () => {
  channelAllowed.mockResolvedValue(false)
  expect(await run()).toBeNull()
  expect(resolveMember).not.toHaveBeenCalled()
})
it('필수 입력 없으면 무시', async () => {
  expect(await run({ slackUserId: undefined })).toBeNull()
})
it('Slack 연결 없는 구성원 → 안내문', async () => {
  resolveMember.mockResolvedValue(null)
  expect(await run()).toContain('Slack 연결')
})
it('LEADS 권한 없음 → 안내문', async () => {
  findUser.mockResolvedValue({ platformRole: 'OPERATOR', adminPermissions: ['ERRORS'] })
  expect(await run()).toContain('도입 신청 권한')
})
it('TOTP 미등록·조회 실패 → 안내문', async () => {
  getTotp.mockResolvedValue(new Set())
  expect(await run()).toContain('2단계 인증')
  getTotp.mockResolvedValue(null)
  expect(await run()).toContain('2단계 인증')
})
