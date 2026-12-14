/** @jest-environment node */
import { GET } from '../route'
import { getUser } from '@/hooks/use-user'
import { getActiveServiceNotice } from '@/lib/service-notice'

jest.mock('@/hooks/use-user', () => ({ getUser: jest.fn() }))
jest.mock('@/lib/service-notice', () => ({ getActiveServiceNotice: jest.fn() }))

beforeEach(() => jest.clearAllMocks())

it('미로그인 401', async () => {
  jest.mocked(getUser).mockResolvedValue(null as never)
  const res = await GET()
  expect(res.status).toBe(401)
  expect(getActiveServiceNotice).not.toHaveBeenCalled()
})

it('로그인 사용자는 공지를 받고 no-store', async () => {
  jest.mocked(getUser).mockResolvedValue({ id: 'u' } as never)
  const notice = { id: 'n', level: 'INFO', message: 'm', linkUrl: null, updatedAt: 'x' }
  jest.mocked(getActiveServiceNotice).mockResolvedValue(notice as never)
  const res = await GET()
  expect(res.status).toBe(200)
  expect(res.headers.get('Cache-Control')).toBe('no-store')
  expect(await res.json()).toEqual({ notice })
})

it('공지 없으면 notice null', async () => {
  jest.mocked(getUser).mockResolvedValue({ id: 'u' } as never)
  jest.mocked(getActiveServiceNotice).mockResolvedValue(null)
  expect(await (await GET()).json()).toEqual({ notice: null })
})
