import { fireEvent, render, screen } from '@testing-library/react'
import { UploadDialog } from '../upload-dialog'

const originalMedia = window.matchMedia
beforeEach(() => {
  window.matchMedia = jest.fn().mockReturnValue({
    matches: false,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })
})
afterEach(() => {
  window.matchMedia = originalMedia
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

test.each([0, 1])(
  '모바일 복원에서 샘플 %i행과 복수 결제 열, 고정 날짜를 원본대로 표시한다',
  async (n) => {
    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    })
    const sample = ['가상', '000', '주소', '20', '10', '미사용값', '']
    sessionStorage.setItem(
      'del:upload:batch',
      JSON.stringify({
        preview: {
          headers: ['받는분', '전화', '주소', '금액A', '금액B', '기타', ''],
          sampleRows: Array(n).fill(sample),
          totalRows: n,
          emptyColumns: [6],
        },
        mapping: { recipientName: [0], phone: [1], address: [2], paymentAmount: [4, 3] },
        orderDateFixed: '2026-12-31',
        paymentIsOrderTotal: true,
        fileName: 'demo.csv',
        fileBase64: 'data:text/csv;base64,YQ==',
        encrypted: false,
      })
    )
    const previous = global.fetch
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ channels: [{ id: 'c', name: '가상몰' }], presets: [] }),
    })) as unknown as typeof fetch
    try {
      render(<UploadDialog batchId="batch" open onOpenChange={jest.fn()} onImported={jest.fn()} />)
      const review = await screen.findByRole('button', { name: '샘플 검토' })
      expect(review).toBeDisabled()
      const channel = screen.getByText('지정 안 함').closest('button')!
      fireEvent.keyDown(channel, { key: 'Enter' })
      fireEvent.click(await screen.findByRole('option', { name: '가상몰' }))
      fireEvent.click(review)
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
      if (n) {
        fireEvent.click(screen.getByRole('button', { name: '상세 보기' }))
        for (const t of [
          '10 / 20',
          '결제금액 (주문 총액)',
          '2026-12-31',
          '미사용값',
          '원본 7 · 컬럼7 (빈 열)',
        ])
          expect(screen.getByText(t)).toBeVisible()
      } else {
        expect(screen.getByText('검토할 샘플이 없습니다')).toBeVisible()
        expect(screen.getByRole('button', { name: '0건 가져오기' })).toBeDisabled()
      }
      fireEvent.click(screen.getByRole('button', { name: '매핑으로 돌아가기' }))
      expect(screen.getByText('필수 3 / 3')).toBeVisible()
      expect(global.fetch).not.toHaveBeenCalledWith('/api/sh/shipping/import', expect.anything())
    } finally {
      global.fetch = previous
    }
  }
)
