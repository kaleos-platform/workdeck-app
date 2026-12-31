import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OrderDetailTable } from '../order-detail-table'

const mockPush = jest.fn()
let mockMobile = false
jest.mock('@/hooks/use-below-sm', () => ({ useBelowSm: () => mockMobile }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }))
jest.mock('sonner', () => ({ toast: { error: jest.fn(), success: jest.fn() } }))
jest.mock('../delivery-file-dialog', () => ({ DeliveryFileDialog: () => null }))
jest.mock('../product-match-dialog', () => ({ ProductMatchDialog: () => null }))

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
  jest.clearAllMocks()
})

const data = ['a', 'b'].map((id) => ({
  id,
  recipientName: '수령인' + id,
  orderNumber: '동일번호',
  items: [],
}))
const clone = '배송 등록에 재등록'

async function setup(mobile: boolean, source = 'MANUAL') {
  mockMobile = mobile
  const calls: string[] = []
  const finish = new Map<string, (res: Response) => void>()
  global.fetch = jest.fn(async (url, init) => {
    if (!init?.method && String(url).startsWith('/api/sh/shipping/batches/test/orders?')) {
      return { ok: true, json: async () => ({ data, total: 2, batchSource: source }) } as Response
    }
    const match = String(url).match(/^\/api\/sh\/shipping\/orders\/(a|b)\/clone$/)
    if (!match || init?.method !== 'POST' || init.body) throw new Error('예상하지 못한 요청')
    calls.push(match[1])
    return new Promise<Response>((resolve) => finish.set(match[1], resolve))
  })
  const user = userEvent.setup()
  render(<OrderDetailTable batchId="test" shippingMethods={[]} />)
  await screen.findByText('수령인a')
  async function action(id: string) {
    const row = within(screen.getByText('수령인' + id).closest('tr')!)
    if (!mobile) return row.getByTitle(clone)
    await user.click(row.getByRole('button', { name: /작업/ }))
    return screen.getByRole('menuitem', { name: clone })
  }
  const complete = async (id: string, ok: boolean) => {
    await act(async () => {
      finish.get(id)!({ ok } as Response)
    })
  }
  return { user, calls, action, complete }
}

test.each([false, true])(
  'A와 B 재등록이 겹쳐도 A를 두 번 복제하지 않는다 (모바일 %s)',
  async (mobile) => {
    const { user, calls, action, complete } = await setup(mobile)
    await user.click(await action('a'))
    await user.click(await action('b'))
    const pending = await action('a')
    fireEvent.click(pending)
    expect(calls).toEqual(['a', 'b'])
    if (mobile) expect(pending).toHaveAttribute('aria-disabled', 'true')
    else expect(pending).toBeDisabled()
    await complete('b', false)
    fireEvent.click(pending)
    expect(calls).toEqual(['a', 'b'])
    expect(mockPush).not.toHaveBeenCalled()
    if (mobile) await user.keyboard('{Escape}')
    await user.click(await action('b'))
    expect(calls).toEqual(['a', 'b', 'b'])
    await complete('b', false)
    await complete('a', true)
    expect(mockPush).toHaveBeenCalledTimes(1)
    expect(mockPush).toHaveBeenCalledWith('/d/seller-ops/shipping/registration')
  }
)

test('N배송 메뉴는 보기만 제공한다', async () => {
  const { user, calls } = await setup(true, 'NAVER_API')
  await user.click(screen.getAllByRole('button', { name: /작업/ })[0])
  expect(screen.getAllByRole('menuitem')).toHaveLength(1)
  expect(screen.getByRole('menuitem', { name: '개인정보 보기' })).toBeVisible()
  expect(calls).toHaveLength(0)
})
