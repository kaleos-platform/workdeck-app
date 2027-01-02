import { render, screen } from '@testing-library/react'
import { ExportLinkEntry } from '../export-link-entry'

let mockQuery = ''
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockQuery),
  usePathname: () => '/settings/billing',
}))
jest.mock('../export-dialog', () => ({
  ExportDialog: ({ spaceId }: { spaceId: string }) => <div role="dialog">{spaceId}</div>,
}))

test('export 파라미터가 있을 때만 — OWNER·ADMIN 은 창, 그 외는 안내', () => {
  const { container, rerender } = render(<ExportLinkEntry spaceId="sp_1" allowed />)
  expect(container).toBeEmptyDOMElement()
  mockQuery = 'export=company-admin'
  rerender(<ExportLinkEntry spaceId="sp_1" allowed />)
  expect(screen.getByRole('dialog')).toHaveTextContent('sp_1')
  rerender(<ExportLinkEntry spaceId="sp_1" allowed={false} />)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('OWNER·ADMIN만')
})
