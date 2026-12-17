/** @jest-environment node */
import { POST } from '../route'

const mockRequireOperator = jest.fn()
const mockWriteAuditLog = jest.fn()
const mockChange = jest.fn()

jest.mock('@/lib/admin/auth', () => ({
  requireOperator: () => mockRequireOperator(),
  writeAuditLog: (...a: unknown[]) => mockWriteAuditLog(...a),
}))
jest.mock('../../../../account/password/route', () => ({
  POST: (...a: unknown[]) => mockChange(...a),
}))

const req = () => new Request('http://x', { method: 'POST', body: '{}' })

beforeEach(() => {
  jest.clearAllMocks()
  mockRequireOperator.mockResolvedValue({ ok: true, user: { id: 'op-1' } })
})

test('운영자가 아니면 그 응답을 돌려주고 변경하지 않는다', async () => {
  const response = new Response(null, { status: 404 })
  mockRequireOperator.mockResolvedValue({ ok: false, response })
  expect(await POST(req())).toBe(response)
  expect(mockChange).not.toHaveBeenCalled()
})

test('성공하면 감사 로그를 서버에서 남긴다', async () => {
  mockChange.mockResolvedValue(new Response('{}', { status: 200 }))
  mockWriteAuditLog.mockResolvedValue(undefined)
  expect((await POST(req())).status).toBe(200)
  expect(mockWriteAuditLog).toHaveBeenCalledWith('op-1', 'account.password.change', 'user', 'op-1')
})

test('실패하면 감사 로그를 남기지 않는다', async () => {
  mockChange.mockResolvedValue(new Response('{}', { status: 400 }))
  expect((await POST(req())).status).toBe(400)
  expect(mockWriteAuditLog).not.toHaveBeenCalled()
})

test('감사 로그가 실패해도 변경 성공 응답을 그대로 준다', async () => {
  mockChange.mockResolvedValue(new Response('{}', { status: 200 }))
  mockWriteAuditLog.mockRejectedValue(new Error('db'))
  jest.spyOn(console, 'error').mockImplementation(() => {})
  expect((await POST(req())).status).toBe(200)
})
