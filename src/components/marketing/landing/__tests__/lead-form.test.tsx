import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LeadForm } from '../lead-form'
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }))
const originalFetch = global.fetch
beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ signupUrl: 'https://app.test/signup?lead=id.signed' }),
  } as Response)
})
afterEach(() => {
  global.fetch = originalFetch
})
it('입력 칸은 이름·직책·휴대폰·이메일·회사명·직원 수 순서다', () => {
  render(<LeadForm deck="recruiting" />)
  const ids = Array.from(
    document.querySelectorAll('#lead-form input:not([name=hp_extra]), #lead-form [role=combobox]')
  ).map((el) => el.id)
  expect(ids.slice(0, 6)).toEqual([
    'lead-name',
    'lead-position',
    'lead-phone',
    'lead-email',
    'lead-company',
    'lead-employees',
  ])
})
it('공개 업무 접수 후 가입 버튼 없이 메일 확인 안내만 보인다', async () => {
  const user = userEvent.setup()
  render(<LeadForm deck="recruiting" />)
  for (const [label, value] of [
    ['이름', '테스트'],
    ['휴대폰 번호', '01012345678'],
    ['이메일', 'test@example.com'],
    ['회사명', '테스트회사'],
    ['직책', '대표'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name: '5~9명' }))
  await user.click(screen.getByRole('checkbox'))
  fireEvent.submit(screen.getByLabelText('이름').closest('form')!)
  await waitFor(() =>
    expect(screen.getByText(/입력하신 이메일로 가입 링크를 보내드렸어요/)).toBeInTheDocument()
  )
  expect(screen.queryByRole('link', { name: '바로 가입하기' })).not.toBeInTheDocument()
})
it('준비중 업무(가입 링크 없음)는 전달된 완료 문구를 그대로 쓴다', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ ok: true }) } as Response)
  const user = userEvent.setup()
  render(<LeadForm deck="finance" doneMessage="출시 알림 신청 완료" />)
  for (const [label, value] of [
    ['이름', '테스트'],
    ['휴대폰 번호', '01012345678'],
    ['이메일', 'test@example.com'],
    ['회사명', '테스트회사'],
    ['직책', '대표'],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  }
  await user.click(screen.getByRole('combobox'))
  await user.click(screen.getByRole('option', { name: '5~9명' }))
  await user.click(screen.getByRole('checkbox'))
  fireEvent.submit(screen.getByLabelText('이름').closest('form')!)
  await waitFor(() => expect(screen.getByText('출시 알림 신청 완료')).toBeInTheDocument())
})
