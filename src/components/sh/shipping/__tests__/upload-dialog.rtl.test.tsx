import { render, screen } from '@testing-library/react'
import { UploadDialog } from '../upload-dialog'

afterEach(() => {
  sessionStorage.clear()
  jest.restoreAllMocks()
})

test('원본 파일 없는 복원도 이미 등록된 주문을 다시 가져올 수 없다', async () => {
  sessionStorage.setItem(
    'del:upload:batch',
    JSON.stringify({
      preview: { headers: ['받는분'], sampleRows: [['가상']], totalRows: 4, emptyColumns: [] },
      fileName: 'orders.xlsx',
      mapping: { recipientName: [0] },
      orderDateFixed: null,
      retry: { created: 2, rows: [4, 5], fileId: 'a'.repeat(64) },
    })
  )
  const previous = global.fetch
  global.fetch = jest.fn(async () => ({
    ok: true,
    json: async () => ({ channels: [], presets: [] }),
  })) as unknown as typeof fetch
  try {
    render(<UploadDialog batchId="batch" open onOpenChange={jest.fn()} onImported={jest.fn()} />)
    expect(await screen.findByText(/2건은 이미 등록됨/)).toBeVisible()
    expect(screen.getByRole('button', { name: '실패한 2행 다시 가져오기' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '파일 다시 선택' })).toBeVisible()
  } finally {
    global.fetch = previous
  }
})
