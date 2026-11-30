import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { InquiryMailboxCard, gmailNav } from '../inquiry-mailbox-card'

const replace = jest.fn()
let search = ''
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/d/inquiry/settings',
  useSearchParams: () => new URLSearchParams(search),
}))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
const fetchWithMfa = jest.fn()
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: (...a: unknown[]) => fetchWithMfa(...a),
  redirectIfMfaRequired: async () => false,
}))

const json = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const mailboxes = [
  { id: 'm1', emailAddress: 'a@x.kr', status: 'ACTIVE', lastError: null },
  { id: 'm2', emailAddress: 'b@x.kr', status: 'REAUTH_REQUIRED', lastError: 'invalid_grant' },
]
const fetchMock = jest.fn()

beforeEach(() => {
  search = ''
  jest.clearAllMocks()
  fetchMock.mockResolvedValue(json(200, { mailboxes }))
  global.fetch = fetchMock as unknown as typeof fetch
})

it('메일함 상태 Badge 와 사람 문구를 보여 준다', async () => {
  render(<InquiryMailboxCard />)
  expect(await screen.findByText('연결됨')).toBeTruthy()
  expect(screen.getByText('다시 연결 필요')).toBeTruthy()
  expect(screen.getByText('Gmail 인증이 만료되었습니다. 다시 연결해 주세요.')).toBeTruthy()
})

it('연결 해제는 확인창을 거쳐 DELETE 한다', async () => {
  render(<InquiryMailboxCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'a@x.kr 연결 해제' }))
  expect(fetchMock).toHaveBeenCalledTimes(1) // 확인 전에는 DELETE 없음
  fireEvent.click(
    (await screen.findAllByRole('button', { name: '연결 해제' })).find((b) =>
      b.closest('[role=alertdialog]')
    )!
  )
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith('/api/d/inquiry/mailboxes/m1', { method: 'DELETE' })
  )
})

it('Gmail 연결은 install 응답 url 로 이동하고, 503 이면 미설정 안내를 한다', async () => {
  const assign = jest.spyOn(gmailNav, 'go').mockImplementation(() => {})
  fetchWithMfa.mockResolvedValueOnce(json(200, { url: 'https://accounts.google.com/x' }))
  render(<InquiryMailboxCard />)
  fireEvent.click(await screen.findByRole('button', { name: 'Gmail 연결' }))
  await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/x'))
  expect(fetchWithMfa).toHaveBeenCalledWith('/api/d/inquiry/gmail/install', { method: 'POST' })

  fetchWithMfa.mockResolvedValueOnce(json(503, { message: 'x' }))
  fireEvent.click(screen.getByRole('button', { name: 'Gmail 연결' }))
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Gmail 연동이 아직 설정되지 않았습니다')
  )
})

it('?gmail= 결과를 토스트로 보여 주고 주소에서 지운다', async () => {
  search = 'tab=general&gmail=scope_missing'
  render(<InquiryMailboxCard />)
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('메일 보내기 권한을 허용해 주세요'))
  expect(replace).toHaveBeenCalledWith('/d/inquiry/settings?tab=general')
})
