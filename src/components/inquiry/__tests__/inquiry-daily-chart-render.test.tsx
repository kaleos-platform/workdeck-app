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
    '최근 30일 접수 5건, 가장 많은 날 12월 4일 5건'
  )
})
