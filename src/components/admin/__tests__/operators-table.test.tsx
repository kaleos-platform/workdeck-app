import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { OperatorsTable } from '../operators-table'
import { ALL_ADMIN_PERMISSIONS, type AdminPermission } from '@/lib/admin/permissions'

const refresh = jest.fn()
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: jest.fn() }) }))
const fetchWithMfa = jest.fn()
jest.mock('@/lib/auth/mfa-client', () => ({
  fetchWithMfa: (...a: unknown[]) => fetchWithMfa(...a),
}))

type Op = {
  id: string
  email: string
  name: string | null
  permissions: AdminPermission[]
  mfaEnrolled: boolean
}
const me: Op = {
  id: 'me',
  email: 'me@x.com',
  name: '나',
  permissions: [...ALL_ADMIN_PERMISSIONS],
  mfaEnrolled: true,
}
const other = (permissions: AdminPermission[], id = 'o1'): Op => ({
  id,
  email: `${id}@x.com`,
  name: '타인',
  permissions,
  mfaEnrolled: false,
})
const setup = (operators: Op[], myPerms: AdminPermission[] = ALL_ADMIN_PERMISSIONS) =>
  render(
    <OperatorsTable operators={operators} currentUserId="me" currentUserPermissions={myPerms} />
  )
const box = (name: string) => screen.getByRole('checkbox', { name })

beforeEach(() => {
  jest.clearAllMocks()
  fetchWithMfa.mockResolvedValue({ ok: true, json: async () => ({}) })
})

it('권한 요약: 전체(12) / 라벨 Badge / 4개 초과 시 외 N', () => {
  setup([
    me,
    other(['USERS', 'BILLING']),
    other(['USERS', 'BILLING', 'DECKS', 'LEADS', 'TEMPLATES', 'ERRORS'], 'o2'),
  ])
  // 모바일 행 목록과 데스크톱 표가 같은 내용을 그린다 — 표 기준으로 확인, 행 목록은 같은 수만큼
  const table = within(screen.getByRole('table'))
  expect(table.getByText('전체(12)')).toBeInTheDocument()
  expect(table.getAllByText('결제 관리')).toHaveLength(2)
  expect(table.getByText('외 2')).toBeInTheDocument()
  expect(table.getByText('me@x.com (나)')).toBeInTheDocument()
  expect(screen.getAllByText('me@x.com (나)')).toHaveLength(2)
})

it('내 행: 운영자 권한 체크박스 잠금+사유, 해제 버튼 없음', () => {
  setup([me, other(['OPERATORS'])])
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[0])
  expect(box('운영자 권한')).toBeDisabled()
  expect(
    screen.getByText('자기 자신의 운영자 권한 관리 권한은 회수할 수 없습니다')
  ).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '운영자 해제' })).not.toBeInTheDocument()
})

it('내 행: 빈 칸은 추가 불가(disabled), 체크된 것은 해제 가능', () => {
  setup([{ ...me, permissions: ['USERS', 'OPERATORS'] }, other(['OPERATORS'])])
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[0])
  expect(box('결제 관리')).toBeDisabled()
  expect(box('사용자')).toBeEnabled()
})

it('OPERATORS 보유자가 1명뿐이면 그 사람의 운영자 권한 잠금·해제 비활성', () => {
  setup([{ ...me, permissions: ['USERS'] }, other(['OPERATORS'])])
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[1])
  expect(box('운영자 권한')).toBeDisabled()
  expect(
    screen.getAllByText('운영자 권한 관리 권한을 가진 사람이 최소 1명 있어야 합니다').length
  ).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: '운영자 해제' })).toBeDisabled()
})

it('내가 갖지 않은 권한 중 대상에게 없는 것은 disabled + 안내', () => {
  setup(
    [{ ...me, permissions: ['OPERATORS', 'USERS'] }, other(['BILLING'])],
    ['OPERATORS', 'USERS']
  )
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[1])
  expect(box('결제 관리')).toBeEnabled() // 대상이 이미 가진 것은 뺄 수 있다
  expect(box('업무 관리')).toBeDisabled()
  expect(box('사용자')).toBeEnabled()
  expect(screen.getAllByText('내가 가진 권한만 줄 수 있습니다').length).toBeGreaterThan(0)
})

it('저장 시 PATCH 본문은 체크된 key 배열이고 refresh 한다', async () => {
  setup([me, other(['USERS'])])
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[1])
  fireEvent.click(box('결제 관리'))
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(refresh).toHaveBeenCalled())
  const [url, init] = fetchWithMfa.mock.calls[0]
  expect(url).toBe('/api/admin/operators/o1')
  expect(init.method).toBe('PATCH')
  expect(JSON.parse(init.body)).toEqual({ permissions: ['USERS', 'BILLING'] })
})

it('서버 오류 문구를 Dialog 안에 그대로 표시한다', async () => {
  fetchWithMfa.mockResolvedValue({ ok: false, json: async () => ({ message: '서버 거부 사유' }) })
  setup([me, other(['USERS'])])
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[1])
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(await screen.findByText('서버 거부 사유')).toBeInTheDocument()
  expect(refresh).not.toHaveBeenCalled()
})

it('해제: 확인 후 DELETE', async () => {
  setup([me, other(['USERS'])])
  fireEvent.click(screen.getAllByRole('button', { name: '권한 수정' })[1])
  fireEvent.click(screen.getByRole('button', { name: '운영자 해제' }))
  expect(
    screen.getByText('o1@x.com 운영자를 해제할까요? 모든 어드민 권한이 사라집니다.')
  ).toBeInTheDocument()
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '해제' }))
  await waitFor(() => expect(refresh).toHaveBeenCalled())
  expect(fetchWithMfa.mock.calls[0][0]).toBe('/api/admin/operators/o1')
  expect(fetchWithMfa.mock.calls[0][1].method).toBe('DELETE')
})

it('추가 Dialog: 내 권한만 선택 가능, POST 본문', async () => {
  setup([{ ...me, permissions: ['OPERATORS', 'USERS'] }], ['OPERATORS', 'USERS'])
  fireEvent.click(screen.getByRole('button', { name: '운영자 추가' }))
  expect(screen.getByText(/인증 앱을 등록한 계정만 추가할 수 있습니다/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /\/auth\/mfa$/ })).toHaveAttribute(
    'href',
    expect.stringMatching(/\/auth\/mfa$/)
  )
  expect(box('결제 관리')).toBeDisabled()
  fireEvent.change(screen.getByLabelText('이메일'), { target: { value: 'new@x.com' } })
  fireEvent.click(box('사용자'))
  fireEvent.click(screen.getByRole('button', { name: '추가' }))
  await waitFor(() => expect(refresh).toHaveBeenCalled())
  const [url, init] = fetchWithMfa.mock.calls[0]
  expect(url).toBe('/api/admin/operators')
  expect(JSON.parse(init.body)).toEqual({ email: 'new@x.com', permissions: ['USERS'] })
})
