import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryFormsList } from '../inquiry-forms-list'

const base = { isActive: true, brand: null, recent30: 0 }
const mockForms = (forms: unknown[]) =>
  (global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ forms }) }))

describe('InquiryFormsList chat30', () => {
  test('집계가 있으면 한 줄과 조작 주의 문구를 보인다', async () => {
    mockForms([
      {
        ...base,
        id: 'a',
        uuid: 'ua',
        name: '폼A',
        chat30: { faqAnswered: 9, resolved: 4, intakeStarted: 3, submitted: 2 },
      },
      { ...base, id: 'b', uuid: 'ub', name: '폼B', chat30: null },
    ])
    render(<InquiryFormsList canAdmin />)
    await waitFor(() => expect(screen.getByText(/FAQ 해결 4 · 접수 전환 3/)).toBeInTheDocument())
    expect(screen.getAllByText('익명 집계 — 조작될 수 있음')).toHaveLength(1)
  })
})

describe('삽입 코드 방식 선택', () => {
  test('기본은 떠 있는 버튼, 페이지 안에 넣기로 바꾸면 data-mode 가 빠진다', async () => {
    mockForms([{ ...base, id: 'a', uuid: 'ua', name: '폼A', chat30: null }])
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    render(<InquiryFormsList canAdmin />)
    const select = (await screen.findByLabelText('삽입 방식')) as HTMLSelectElement
    expect(select.value).toBe('launcher')
    fireEvent.click(screen.getByRole('button', { name: /삽입 코드 복사/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0][0]).toContain('data-mode="launcher"')
    fireEvent.change(select, { target: { value: 'inline' } })
    fireEvent.click(screen.getByRole('button', { name: /복사/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
    expect(writeText.mock.calls[1][0]).not.toContain('data-mode')
  })
})
