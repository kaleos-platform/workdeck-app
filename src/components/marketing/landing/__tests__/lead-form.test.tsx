import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { LeadForm } from '../lead-form'
jest.mock('@/lib/analytics', () => ({ track: jest.fn() }))
const originalFetch = global.fetch
beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true }),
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
it('doneMessage 가 없으면 가입 여부와 무관한 기본 완료 문구만 보인다', async () => {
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
    expect(screen.getByText(/입력하신 이메일로 안내 메일을 보내드려요/)).toBeInTheDocument()
  )
  expect(screen.queryByRole('link', { name: '바로 가입하기' })).not.toBeInTheDocument()
})
it('준비중 업무는 전달된 완료 문구를 그대로 쓴다', async () => {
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

it.each([
  ['010-1234-5678', '01012345678'],
  ['+82 10-1234-5678', '01012345678'],
  ['010-1234-56789', '010123456789'], // 11자리를 넘으면 자르지 않고 오류가 나게 둔다
])('휴대폰 칸에 %s 를 붙여넣으면 %s', async (raw, expected) => {
  const user = userEvent.setup()
  render(<LeadForm deck="recruiting" />)
  const phone = screen.getByLabelText('휴대폰 번호')
  // user-event 는 type="tel" 에 maxLength 를 적용하지 않는다 — 브라우저가 원문을 자르지 않는지는 속성으로 본다
  expect((phone as HTMLInputElement).maxLength).toBeGreaterThanOrEqual(raw.length)
  await user.click(phone)
  await user.paste(raw)
  expect(phone).toHaveValue(expected)
})
