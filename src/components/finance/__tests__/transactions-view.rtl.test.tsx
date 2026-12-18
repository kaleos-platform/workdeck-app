import React from 'react'
import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { TransactionsView } from '../transactions-view'

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() } }))

const account = { id: 'bank', kind: 'BANK', name: '운영통장' }
const suggestion = { categoryId: 'fee', categoryName: '택배비', reason: '적요 일치' }
const row = {
  id: 'one',
  txnDate: '2026-12-16',
  description: '예시택배',
  amount: 3200,
  direction: 'OUT',
  account,
  accountId: account.id,
  memo: '기존',
  classStatus: 'UNCLASSIFIED',
  resolution: 'DUP_CHANGED',
  excludeFromAnalysis: false,
  ruleSuggestion: suggestion,
}
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response
const originalFetch = global.fetch
const originalMedia = window.matchMedia
afterEach(() => {
  global.fetch = originalFetch
  window.matchMedia = originalMedia
  jest.clearAllMocks()
})

async function setup(mobile: boolean, withSecondRow = false) {
  window.matchMedia = jest.fn().mockReturnValue({
    matches: mobile,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  })
  const user = userEvent.setup()
  let release!: (ok: boolean) => void
  const first = new Promise<boolean>((resolve) => {
    release = resolve
  })
  const server = { ...row }
  const writes: Record<string, unknown>[] = []
  global.fetch = jest.fn(async (input, init) => {
    const path = String(input).split('?')[0]
    if (path === '/api/finance/staging/one' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body))
      writes.push(body)
      if (writes.length === 1 && !(await first))
        return response({ message: '메모 저장 실패' }, false)
      Object.assign(server, body)
      return response({})
    }
    if (path === '/api/finance/staging')
      return response({
        rows: [{ ...server }, ...(withSecondRow ? [{ ...row, id: 'two', memo: '다른 행' }] : [])],
        counts: { total: 1, unclassified: 1, review: 0, dup: 1, dupTotal: 1, classified: 0 },
      })
    if (path === '/api/finance/transactions') return response({ rows: [], total: 0 })
    if (path === '/api/finance/accounts') return response({ accounts: [account] })
    if (path === '/api/finance/categories') return response({ tree: [] })
    throw Error('예상하지 못한 요청 ' + path)
  }) as typeof fetch
  render(<TransactionsView />)
  const [memo] = await screen.findAllByRole('textbox', { name: '메모' })
  await user.clear(memo)
  await user.type(memo, '최신 메모')
  await user.click(screen.getAllByRole('button', { name: '적용' })[0])
  await waitFor(() => expect(writes).toEqual([{ memo: '최신 메모' }]))
  return { user, writes, server, release, memo }
}

describe.each([false, true])('거래 메모 저장 순서 (모바일 %s)', (mobile) => {
  test('느린 blur 저장이 끝나야 최신 값으로 분류창을 열고 기존 메모가 서버에 덮이지 않는다', async () => {
    const { user, writes, server, release } = await setup(mobile)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await act(async () => release(true))
    const dialog = await screen.findByRole('dialog', { name: '계정과목 분류' })
    expect(within(dialog).getByRole('textbox')).toHaveValue('최신 메모')
    await user.click(within(dialog).getByRole('button', { name: '적용' }))
    await waitFor(() => expect(writes).toHaveLength(2))
    expect(writes[1]).toEqual({ categoryId: 'fee', learn: false, memo: '최신 메모' })
    expect(server.memo).toBe('최신 메모')
  })

  test('메모 저장 실패 시 분류를 중단하고 원래 메모를 복원한다', async () => {
    const { release, writes, memo, server } = await setup(mobile)
    await act(async () => release(false))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('메모 저장 실패'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(writes).toHaveLength(1)
    expect(memo).toHaveValue('기존')
    expect(server.memo).toBe('기존')
  })
})

test('늦게 끝난 첫 행의 저장은 다른 행의 분류창을 덮지 않는다', async () => {
  const { user, release, server } = await setup(true, true)
  await user.click(screen.getAllByRole('button', { name: '적용' })[1])
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('textbox')).toHaveValue('다른 행')
  await act(async () => release(true))
  expect(within(screen.getByRole('dialog')).getByRole('textbox')).toHaveValue('다른 행')
  expect(server.memo).toBe('최신 메모')
})
test('메모 저장 중 전체 거래로 이동하면 뒤늦게 확인창을 열지 않는다', async () => {
  const { user, release, server } = await setup(false)
  await user.click(screen.getByRole('tab', { name: '전체 거래' }))
  await act(async () => release(true))
  expect(server.memo).toBe('최신 메모')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('표에서 카드로 바뀌어도 응답을 기다리는 메모는 다시 편집할 수 없다', async () => {
  const { release } = await setup(false)
  const media = window.matchMedia('(width < 40rem)')
  Object.assign(media, { matches: true })
  act(() => {
    for (const [, listener] of (media.addEventListener as jest.Mock).mock.calls) listener()
  })
  expect(screen.getByRole('textbox', { name: '메모' })).toBeDisabled()
  await act(async () => release(true))
  expect(within(await screen.findByRole('dialog')).getByRole('textbox')).toHaveValue('최신 메모')
})
