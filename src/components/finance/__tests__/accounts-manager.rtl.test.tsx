import React from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { FinanceAccountsManager } from '../accounts-manager'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))
jest.mock('../class-rules-manager', () => ({ ClassRulesManager: () => <p>규칙 목록</p> }))

type Category = {
  id: string
  name: string
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER'
  parentId: string | null
  code: string | null
  alias: string | null
  groupLabel: string | null
  flowRole: 'COGS' | 'OPEX' | null
  isSystem: boolean
  isActive: boolean
  sortOrder: number
  _count: { transactions: number }
  children: Category[]
}

function category(id: string, name: string, overrides: Partial<Category> = {}): Category {
  return {
    id,
    name,
    type: 'EXPENSE',
    parentId: null,
    code: null,
    alias: null,
    groupLabel: null,
    flowRole: null,
    isSystem: false,
    isActive: true,
    sortOrder: 0,
    _count: { transactions: 0 },
    children: [],
    ...overrides,
  }
}

function fixture() {
  return [
    category('expense', '지출', {
      children: [
        category('empty', '빈 비용 대분류', { parentId: 'expense', isSystem: true }),
        category('delivery', '배송 비용', {
          parentId: 'expense',
          flowRole: 'OPEX',
          children: [
            category('fee', '택배 수수료', {
              parentId: 'delivery',
              groupLabel: '변동',
              _count: { transactions: 12 },
            }),
            category('inactive', '옛 운송비', { parentId: 'delivery', isActive: false }),
          ],
        }),
      ],
    }),
    category('transfer', '이체', {
      type: 'TRANSFER',
      children: [
        category('system-transfer', '기본 이체', {
          parentId: 'transfer',
          type: 'TRANSFER',
          isSystem: true,
        }),
        category('custom-transfer', '사용자 이체', { parentId: 'transfer', type: 'TRANSFER' }),
      ],
    }),
  ]
}

let mediaListeners: Set<(event: MediaQueryListEvent) => void>
let belowSm: boolean
let fetchMock: jest.Mock
let tree: Category[]
let mutationFailure: string | null

function allNodes(nodes: Category[]): Category[] {
  return nodes.flatMap((node) => [node, ...allNodes(node.children)])
}

function writes(method?: string) {
  return fetchMock.mock.calls.filter(
    ([, init]) => init?.method && (!method || init.method === method)
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  tree = fixture()
  mutationFailure = null
  belowSm = true
  mediaListeners = new Set()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: jest.fn((media: string) => ({
      media,
      get matches() {
        return belowSm
      },
      onchange: null,
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) =>
        mediaListeners.add(listener),
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) =>
        mediaListeners.delete(listener),
    })),
  })
  jest.spyOn(window, 'confirm').mockReturnValue(false)
  fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) {
      if (mutationFailure) return { ok: false, json: async () => ({ message: mutationFailure }) }
      const id = url.split('/').at(-1)
      if (init.method === 'PATCH') {
        const node = allNodes(tree).find((item) => item.id === id)
        if (node) Object.assign(node, JSON.parse(String(init.body)))
      }
      return { ok: true, json: async () => ({}) }
    }
    return {
      ok: true,
      json: async () =>
        url.includes('/rules') ? { rules: [] } : { tree: JSON.parse(JSON.stringify(tree)) },
    }
  })
  global.fetch = fetchMock
})

afterEach(() => jest.restoreAllMocks())

async function start() {
  const user = userEvent.setup()
  render(<FinanceAccountsManager />)
  await screen.findByText('빈 비용 대분류')
  return user
}

async function openActions(user: ReturnType<typeof userEvent.setup>, name: string) {
  const trigger = screen.getByRole('button', { name: `${name} 작업` })
  await user.click(trigger)
  return trigger
}

async function expandDelivery(user: ReturnType<typeof userEvent.setup>) {
  const row = screen.getByText('배송 비용').parentElement!.parentElement!
  await user.click(within(row).getByRole('button', { name: '펼치기' }))
}

test('빈 대분류도 펼칠 수 있고 행 메뉴는 트리와 손익 분류를 바꾸지 않는다', async () => {
  const user = await start()
  const row = screen.getByText('빈 비용 대분류').parentElement!.parentElement!
  await user.click(within(row).getByRole('button', { name: '펼치기' }))
  expect(screen.getByPlaceholderText('운영 항목 이름 (예: 택배비)')).toBeInTheDocument()
  await openActions(user, '빈 비용 대분류')
  expect(screen.getByRole('menuitem', { name: '이름 변경' })).toBeInTheDocument()
  await user.keyboard('{Escape}')
  expect(within(row).getByRole('button', { name: '접기' })).toBeInTheDocument()
  expect(writes()).toHaveLength(0)
})

test.each([
  ['기본 이체', ['비활성화']],
  ['사용자 이체', ['편집', '비활성화', '삭제']],
  ['빈 비용 대분류', ['이름 변경', '비활성화', '삭제']],
])('%s 메뉴는 허용된 동작만 노출한다', async (name, actions) => {
  const user = await start()
  await openActions(user, name)
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(actions)
  if (actions.includes('삭제')) expect(screen.getByRole('separator')).toBeInTheDocument()
})

test('사용 중 하위 항목 삭제 취소는 요청하지 않고 승인하면 해당 ID만 한 번 삭제한다', async () => {
  const user = await start()
  await expandDelivery(user)
  await openActions(user, '택배 수수료')
  await user.click(screen.getByRole('menuitem', { name: '삭제' }))
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/12건.*거래는 보존.*비활성화/))
  expect(writes('DELETE')).toHaveLength(0)
  jest.mocked(window.confirm).mockReturnValue(true)
  await openActions(user, '택배 수수료')
  await user.click(screen.getByRole('menuitem', { name: '삭제' }))
  await waitFor(() => expect(writes('DELETE')).toHaveLength(1))
  expect(writes('DELETE')[0]).toEqual(['/api/finance/categories/fee', { method: 'DELETE' }])
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(([url, init]) => url === '/api/finance/categories' && !init)
    ).toHaveLength(2)
  )
})

test('자식 있는 대분류 삭제는 하위 수와 연결 거래 수를 확인한다', async () => {
  const user = await start()
  await openActions(user, '배송 비용')
  await user.click(screen.getByRole('menuitem', { name: '삭제' }))
  expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/하위 2개.*12건.*거래는 보존/))
  expect(writes()).toHaveLength(0)
})

test.each([
  ['옛 운송비', 'inactive', '활성화', true],
  ['택배 수수료', 'fee', '비활성화', false],
  ['기본 이체', 'system-transfer', '비활성화', false],
])('%s 활성 상태를 해당 ID로 반전하고 재조회한다', async (name, id, action, isActive) => {
  const user = await start()
  if (id !== 'system-transfer') await expandDelivery(user)
  await openActions(user, name)
  await user.click(screen.getByRole('menuitem', { name: action }))
  await waitFor(() => expect(writes('PATCH')).toHaveLength(1))
  const [url, init] = writes('PATCH')[0]
  expect(url).toBe(`/api/finance/categories/${id}`)
  expect(JSON.parse(String(init.body))).toEqual({ isActive })
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(
        ([path, options]) => path === '/api/finance/categories' && !options
      )
    ).toHaveLength(2)
  )
  await openActions(user, name)
  expect(
    screen.getByRole('menuitem', { name: isActive ? '비활성화' : '활성화' })
  ).toBeInTheDocument()
})

test.each(['취소', '저장'])(
  '하위 편집은 기존 Dialog를 열고 %s 후 원래 작업 버튼에 포커스를 돌린다',
  async (action) => {
    const user = await start()
    await expandDelivery(user)
    const trigger = await openActions(user, '택배 수수료')
    await user.click(screen.getByRole('menuitem', { name: '편집' }))
    const dialog = await screen.findByRole('dialog', { name: '항목 편집' })
    expect(within(dialog).getByText('원가 성격')).toBeInTheDocument()
    expect(within(dialog).getByText('상위 대분류')).toBeInTheDocument()
    const input = within(dialog).getByDisplayValue('택배 수수료')
    if (action === '저장') {
      await user.clear(input)
      await user.type(input, '택배 비용')
    }
    await user.click(within(dialog).getByRole('button', { name: action }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    if (action === '취소') expect(writes()).toHaveLength(0)
    else {
      expect(writes('PATCH')).toHaveLength(1)
      expect(writes('PATCH')[0][0]).toBe('/api/finance/categories/fee')
      expect(JSON.parse(String(writes('PATCH')[0][1].body))).toEqual({
        name: '택배 비용',
        groupLabel: '변동',
      })
    }
  }
)

test('대분류 이름 변경과 손익 역할은 기존 편집·분류 저장 경로를 사용한다', async () => {
  const user = await start()
  await openActions(user, '빈 비용 대분류')
  await user.click(screen.getByRole('menuitem', { name: '이름 변경' }))
  const dialog = await screen.findByRole('dialog', { name: '대분류 편집' })
  expect(within(dialog).queryByText('원가 성격')).not.toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: '취소' }))
  const row = screen.getByText('빈 비용 대분류').parentElement!.parentElement!
  await user.click(within(row).getByRole('button', { name: /미지정/ }))
  await user.click(screen.getByRole('menuitem', { name: '매출원가' }))
  await waitFor(() => expect(writes('PATCH')).toHaveLength(1))
  expect(writes('PATCH')[0][0]).toBe('/api/finance/categories/empty')
  expect(JSON.parse(String(writes('PATCH')[0][1].body))).toEqual({ flowRole: 'COGS' })
})

test('메뉴가 열린 채 sm 이상으로 바뀌면 포털을 닫고 구독을 해제한다', async () => {
  const user = userEvent.setup()
  const view = render(<FinanceAccountsManager />)
  await screen.findByText('기본 이체')
  await openActions(user, '기본 이체')
  expect(screen.getByRole('menu')).toBeInTheDocument()
  act(() => {
    belowSm = false
    mediaListeners.forEach((listener) => listener({ matches: false } as MediaQueryListEvent))
  })
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument())
  view.unmount()
  expect(mediaListeners.size).toBe(0)
})

test('삭제 실패는 오류를 표시하고 재조회·성공 메시지를 보내지 않는다', async () => {
  const user = await start()
  mutationFailure = '표준 항목은 삭제할 수 없습니다'
  jest.mocked(window.confirm).mockReturnValue(true)
  await openActions(user, '사용자 이체')
  await user.click(screen.getByRole('menuitem', { name: '삭제' }))
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(mutationFailure))
  expect(toast.success).not.toHaveBeenCalled()
  expect(
    fetchMock.mock.calls.filter(([url, init]) => url === '/api/finance/categories' && !init)
  ).toHaveLength(1)
})
