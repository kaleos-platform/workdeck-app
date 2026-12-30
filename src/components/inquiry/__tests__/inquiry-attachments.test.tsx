import { render, screen, waitFor } from '@testing-library/react'
import { InquiryAttachments } from '../inquiry-attachments'

function mockFetch(attachments: unknown[], ok = true) {
  global.fetch = jest.fn(async () => ({ ok, json: async () => ({ attachments }) })) as never
}

test('0건이면 아무것도 그리지 않는다', async () => {
  mockFetch([])
  const { container } = render(<InquiryAttachments conversationId="c1" />)
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
})

test('2건이면 새 탭 링크 2개와 안내 문구', async () => {
  mockFetch([
    { id: 'a', url: 'https://s/a', mimeType: 'image/jpeg', sizeBytes: 1 },
    { id: 'b', url: 'https://s/b', mimeType: 'image/png', sizeBytes: 2 },
  ])
  render(<InquiryAttachments conversationId="c1" />)
  const links = await screen.findAllByRole('link')
  expect(links).toHaveLength(2)
  links.forEach((l) => {
    expect(l).toHaveAttribute('target', '_blank')
    expect(l).toHaveAttribute('rel', 'noopener noreferrer')
  })
  expect(screen.getByAltText('첨부 사진 1')).toBeInTheDocument()
  expect(screen.getByText('종결 30일 뒤 자동 삭제돼요')).toBeInTheDocument()
})

test('url null이면 자리표시', async () => {
  mockFetch([{ id: 'a', url: null, mimeType: 'image/jpeg', sizeBytes: 1 }])
  render(<InquiryAttachments conversationId="c1" />)
  expect(await screen.findByText('불러오지 못함')).toBeInTheDocument()
  expect(screen.queryByRole('link')).toBeNull()
})

test('실패하면 렌더 안 함', async () => {
  mockFetch([], false)
  const { container } = render(<InquiryAttachments conversationId="c1" />)
  await waitFor(() => expect(global.fetch).toHaveBeenCalled())
  expect(container).toBeEmptyDOMElement()
})
