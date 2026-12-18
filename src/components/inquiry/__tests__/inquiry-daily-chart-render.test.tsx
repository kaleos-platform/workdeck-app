import { render, screen } from '@testing-library/react'
import { InquiryDailyChart } from '../inquiry-daily-chart'

beforeAll(() => {
  window.matchMedia = jest.fn(() => ({
    matches: false,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia
})

it('role=img + 요약 aria-label 을 가진다', () => {
  render(<InquiryDailyChart days={[{ date: '2026-12-04', received: 5 }]} />)
  expect(screen.getByRole('img')).toHaveAttribute(
    'aria-label',
    '최근 1일 접수 5건, 가장 많은 날 12월 4일 5건'
  )
})

it('모바일은 실제로 그린 14일만 말한다', () => {
  window.matchMedia = jest.fn(() => ({
    matches: true,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })) as unknown as typeof window.matchMedia
  const days = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, '0')}`,
    received: 1,
  }))
  render(<InquiryDailyChart days={days} />)
  expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(/^최근 14일 접수 14건/)
})
