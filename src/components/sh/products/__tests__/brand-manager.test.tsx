import { render, screen } from '@testing-library/react'
import { BrandManager } from '../brand-manager'

jest.mock('sonner', () => ({ toast: { error: jest.fn() } }))

it('읽기 전용 목록(상품 수)과 설정 → 회사·브랜드 링크만 보이고 추가·수정·삭제 UI 는 없다', async () => {
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ brands: [{ id: 'b1', name: '미닝랩', _count: { products: 42 } }] }),
  }) as unknown as typeof fetch
  render(<BrandManager />)
  expect(await screen.findByText('미닝랩 · 상품 42')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /브랜드 관리 열기/ })).toHaveAttribute(
    'href',
    '/settings/company?tab=brands'
  )
  expect(screen.queryByRole('button')).not.toBeInTheDocument()
})
