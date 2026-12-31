import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
})

function uploadFixture(mode: 'partial' | 'lost' | 'split' | 'lostAllow' | 'password') {
  const preview = {
    headers: ['받는분', '전화', '주소', '주문일자', '주문번호'],
    sampleRows: [['수령인', '01012345678', '주소', '2026-12-31', 'A']],
    totalRows: 1,
    emptyColumns: [],
  }
  sessionStorage.setItem(
    'del:upload:batch',
    JSON.stringify({
      preview,
      mapping: { recipientName: [0], phone: [1], address: [2], orderDate: [3], orderNumber: [4] },
      encrypted: mode === 'password',
      fileName: 'test.xlsx',
      fileBase64: 'data:application/octet-stream;base64,YQ==',
    })
  )
  const policies: string[] = []
  const passwords: string[] = []
  let stored = mode === 'split' || mode === 'lostAllow' ? 1 : 0
  const onImported = jest.fn()
  const json = (data: unknown, status = 200) => ({
    ok: status === 200,
    status,
    json: async () => data,
  })
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/channels?isActive=true')
      return json({ channels: [{ id: 'c', name: '예시몰' }] })
    if (url.endsWith('/column-mapping-presets')) return json({ presets: [] })
    const form = init?.body as FormData
    if (url === '/api/sh/shipping/import/preview') {
      if (!form.has('columnMapping')) return json(preview)
      if (mode === 'password') {
        passwords.push(String(form.get('password')))
        if (passwords.length === 1) return json({ code: 'WRONG_PASSWORD' }, 422)
      }
      return json({
        ...preview,
        duplicateCount: stored ? 1 : 0,
        duplicateOrderNumbers: stored ? ['A'] : [],
      })
    }
    if (url !== '/api/sh/shipping/import') throw new Error('예상하지 못한 요청')
    const policy = String(form.get('duplicatePolicy'))
    if (policy === 'allow') expect(form.getAll('confirmedOrderNumber')).toEqual(['A'])
    policies.push(policy)
    const created = !stored || policy === 'allow' ? 1 : 0
    stored += created
    if (policies.length === 1 && (mode === 'lost' || mode === 'lostAllow'))
      throw new Error('응답 유실')
    if (policies.length === 1 && mode === 'partial')
      return json({
        created,
        errorCount: 1,
        errors: [{ row: 3, message: '파싱 실패' }],
        retryRows: [3],
        retryFileId: 'a'.repeat(64),
      })
    return json({ created, skippedCount: 1 - created, errorCount: 0, errors: [] })
  }) as unknown as typeof fetch
  render(<UploadDialog batchId="batch" open onOpenChange={jest.fn()} onImported={onImported} />)
  return { policies, passwords, onImported, stored: () => stored }
}

async function chooseChannel() {
  const channel = (await screen.findByText('지정 안 함')).closest('button')!
  fireEvent.keyDown(channel, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('option', { name: '예시몰' }))
}
async function submitImport() {
  const button = await screen.findByRole('button', { name: '1건 가져오기' })
  await waitFor(() => expect(button).toBeEnabled())
  await act(async () => {
    fireEvent.click(button)
  })
}

test.each(['partial', 'lost'] as const)(
  '%s 이후 새 파일 또는 재시도에서 이미 등록된 주문을 건너뛴다',
  async (mode) => {
    const state = uploadFixture(mode)
    await chooseChannel()
    await submitImport()
    if (mode === 'partial') {
      fireEvent.click(await screen.findByRole('button', { name: '새 파일 업로드' }))
      const input = document.querySelector('input[type=file]')!
      fireEvent.change(input, { target: { files: [new File(['수정 파일'], 'fixed.xlsx')] } })
    }
    expect(await screen.findByText('이미 등록된 주문번호 1건')).toBeVisible()
    expect(screen.getByRole('button', { name: '건너뛰기' })).toHaveAttribute('aria-pressed', 'true')
    expect(state.policies).toEqual(['skip'])
    await submitImport()
    await waitFor(() => expect(state.onImported).toHaveBeenCalledWith(0))
    expect(state.policies).toEqual(['skip', 'skip'])
    expect(state.stored()).toBe(1)
    expect(sessionStorage.getItem('del:upload:batch')).toBeNull()
  }
)

test('분할 등록은 그래도 등록을 선택하고 확정할 때만 allow 전송', async () => {
  const state = uploadFixture('split')
  await chooseChannel()
  fireEvent.click(await screen.findByRole('button', { name: '그래도 등록' }))
  expect(state.policies).toEqual([])
  await submitImport()
  await waitFor(() => expect(state.onImported).toHaveBeenCalledWith(1))
  expect(state.policies).toEqual(['allow'])
  expect(state.stored()).toBe(2)
})

test('복원된 암호 파일은 오입력 후 올바른 암호로 확인해야 한 번만 가져온다', async () => {
  const state = uploadFixture('password')
  await chooseChannel()
  await submitImport()
  for (const value of ['wrong', 'correct']) {
    expect(state.policies).toEqual([])
    fireEvent.change(await screen.findByLabelText('비밀번호'), { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '확인' }))
    if (value === 'wrong')
      expect(await screen.findByText('비밀번호가 올바르지 않습니다')).toBeVisible()
  }
  await waitFor(() => expect(state.onImported).toHaveBeenCalledWith(1))
  expect(state.passwords).toEqual(['wrong', 'correct'])
  expect(state.policies).toEqual(['skip'])
  expect(sessionStorage.getItem('del:upload:batch')).toBeNull()
})

test('허용한 요청의 응답이 유실되면 다시 확인하고 기본 건너뛰기로 복귀한다', async () => {
  const state = uploadFixture('lostAllow')
  await chooseChannel()
  fireEvent.click(await screen.findByRole('button', { name: '그래도 등록' }))
  await submitImport()
  expect(await screen.findByRole('button', { name: '건너뛰기' })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await submitImport()
  await waitFor(() => expect(state.onImported).toHaveBeenCalledWith(0))
  expect(state.policies).toEqual(['allow', 'skip'])
  expect(state.stored()).toBe(2)
})
