import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WorkspaceSetupForm } from '../workspace-setup-form'
import { track } from '@/lib/analytics'
import { toast } from 'sonner'

const router = { push: jest.fn(), refresh: jest.fn() }
jest.mock('next/navigation', () => ({ useRouter: () => router }))
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: null, signOut: jest.fn() }) }))
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

beforeEach(() => jest.clearAllMocks())

it('신청 회사명이 미리 채워지고 「작업 공간 만들기」 문구를 쓴다', () => {
  render(<WorkspaceSetupForm redirectTo={null} defaultName="크림드" />)
  expect(screen.getByDisplayValue('크림드')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '작업 공간 만들기' })).toBeInTheDocument()
})
it('안내·라벨·검증 메시지·토스트에 「워크스페이스」 대신 「작업 공간」을 쓴다', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) })
    .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({}) }) as never
  const { container } = render(<WorkspaceSetupForm redirectTo={null} defaultName="크림드" />)
  expect(screen.getByText('사업자명(상호)을 작업 공간 이름으로 입력하세요')).toBeInTheDocument()
  expect(screen.getByText('작업 공간 이름')).toBeInTheDocument()
  fireEvent.change(screen.getByDisplayValue('크림드'), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: '작업 공간 만들기' }))
  expect(await screen.findByText('작업 공간 이름을 입력해주세요')).toBeInTheDocument()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '크림드' } })
  fireEvent.click(screen.getByRole('button', { name: '작업 공간 만들기' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith('작업 공간 생성에 실패했습니다'))
  fireEvent.click(screen.getByRole('button', { name: '작업 공간 만들기' }))
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('작업 공간이 생성되었습니다!'))
  expect(container.textContent).not.toContain('워크스페이스')
})
it('수정해서 만들 수 있고 sign_up 은 201 일 때 1회만 보낸다', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, status: 201, json: async () => ({}) }) as never
  render(<WorkspaceSetupForm redirectTo="/my-deck?subscribe=recruiting" defaultName="크림드" />)
  fireEvent.change(screen.getByDisplayValue('크림드'), { target: { value: '크림드 스토어' } })
  fireEvent.click(screen.getByRole('button', { name: '작업 공간 만들기' }))
  await waitFor(() => expect(router.push).toHaveBeenCalledWith('/my-deck?subscribe=recruiting'))
  expect(JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body)).toEqual({
    name: '크림드 스토어',
  })
  expect(track).toHaveBeenCalledTimes(1)
  expect(track).toHaveBeenCalledWith('sign_up')
})
