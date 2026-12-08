import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { AgentTokensCard } from '../agent-tokens-card'

// fetchWithMfa 는 실제 구현을 쓰고, 단계 인증 다이얼로그·세션만 대체한다.
jest.mock('@/lib/auth/mfa-client', () => ({
  ...jest.requireActual('@/lib/auth/mfa-client'),
  redirectIfMfaRequired: jest.fn(async () => false),
}))
jest.mock('@/components/auth/mfa-step-up-dialog', () => ({
  requestMfaStepUp: jest.fn(async () => 'verified'),
}))
jest.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ auth: { getSession: jest.fn(async () => ({})) } }),
}))

const res = (body: unknown, status = 200) => {
  const r = { ok: status < 400, status, json: async () => body, clone: () => r }
  return Promise.resolve(r)
}
const agent = {
  id: 'ag1',
  name: '테스트 에이전트',
  kind: 'agent',
  scopes: ['ads:read'],
  status: 'ACTIVE',
  tokens: [
    {
      id: 't0',
      createdAt: '2026-10-01T00:00:00Z',
      lastUsedAt: null,
      expiresAt: '2099-01-01T00:00:00Z',
      revokedAt: null,
    },
  ],
}
let fetchMock: jest.Mock

beforeEach(() => {
  fetchMock = jest.fn((url: string, init?: RequestInit) => {
    if (url.startsWith('/api/spaces/members')) return res({ spaceId: 'sp-1' })
    if (url === '/api/spaces/sp-1/agents/ag1/tokens' && init?.method === 'POST')
      return res({ tokenId: 't1', token: 'wdk_agt_t1.TESTTOKEN', expiresAt: '2027-01-01' }, 201)
    if (url === '/api/spaces/sp-1/agents') return res({ agents: [agent] })
    return res({}, 404)
  })
  global.fetch = fetchMock as unknown as typeof fetch
})

it('에이전트를 나열하고 발급한 토큰은 대화상자에서 한 번만 보여 준다', async () => {
  render(<AgentTokensCard />)
  expect(await screen.findByText('테스트 에이전트')).toBeInTheDocument()
  expect(screen.getByText('ads:read')).toBeInTheDocument()
  expect(screen.getByText('활성', { selector: 'td' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: '토큰 발급' }))
  fireEvent.click(await screen.findByRole('button', { name: '발급' }))
  const input = await screen.findByLabelText('발급된 토큰')
  expect(input).toHaveValue('wdk_agt_t1.TESTTOKEN')
  expect(screen.getByText('이 창을 닫으면 다시 볼 수 없습니다.')).toBeInTheDocument()
  expect(JSON.parse(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')[1].body)).toEqual({
    expiresInDays: 90,
  })

  fireEvent.click(screen.getByRole('button', { name: '닫기' }))
  await waitFor(() => expect(screen.queryByLabelText('발급된 토큰')).not.toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: '토큰 발급' }))
  await screen.findByRole('button', { name: '발급' })
  expect(screen.queryByDisplayValue('wdk_agt_t1.TESTTOKEN')).not.toBeInTheDocument()
})

// 회귀: 현재 Space(쿠키)가 다른 탭에서 바뀌어도 제목은 발급 대상(members 응답 spaceId)의 이름.
it('토큰 발급 대화상자 제목에 발급 대상 Space 이름이 보인다', async () => {
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url: string, init?: RequestInit) =>
    url === '/api/spaces/current'
      ? res({ current: { id: 'sp-2', name: 'Space B' } })
      : url.startsWith('/api/spaces/members')
        ? res({ spaceId: 'sp-1', spaceName: 'Space A' })
        : base(url, init)
  )
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  fireEvent.click(screen.getByRole('button', { name: '토큰 발급' }))
  expect(await screen.findByText('「Space A」 토큰 발급')).toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: '발급' }))
  await waitFor(() =>
    expect(fetchMock.mock.calls.find((c) => c[1]?.method === 'POST')?.[0]).toBe(
      '/api/spaces/sp-1/agents/ag1/tokens'
    )
  )
})

it('Space 이름을 못 받으면 대화상자 제목은 기존 문구다', async () => {
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  fireEvent.click(screen.getByRole('button', { name: '토큰 발급' }))
  expect(await screen.findByRole('heading', { name: '토큰 발급' })).toBeInTheDocument()
})

it('권한 저장이 MFA_REQUIRED 여도 인증 후 같은 PATCH 를 다시 보내 저장하고 닫는다', async () => {
  const base = fetchMock.getMockImplementation()!
  let patches = 0
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (url === '/api/spaces/sp-1/agents/ag1' && init?.method === 'PATCH') {
      patches += 1
      return patches === 1 ? res({ code: 'MFA_REQUIRED' }, 403) : res({ ok: true })
    }
    return base(url, init)
  })
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  fireEvent.click(screen.getByRole('button', { name: '권한 수정' }))
  fireEvent.click(await screen.findByRole('button', { name: '저장' }))
  await waitFor(() => expect(patches).toBe(2))
  const bodies = fetchMock.mock.calls.filter((c) => c[1]?.method === 'PATCH').map((c) => c[1].body)
  expect(bodies[0]).toBe(bodies[1])
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument()
  )
  const listCalls = fetchMock.mock.calls.filter((c) => c[0] === '/api/spaces/sp-1/agents')
  expect(listCalls.length).toBeGreaterThanOrEqual(2)
})

const listWith = (a: object) =>
  fetchMock.mockImplementation((url: string) =>
    url.startsWith('/api/spaces/members')
      ? res({ spaceId: 'sp-1' })
      : url === '/api/spaces/sp-1/agents'
        ? res({ agents: [a] })
        : res({}, 404)
  )

it('권한 수정은 업무별 읽기/쓰기 + 비밀값만 보이고 초안 바로 만들기·browser·slack 선택은 없다', async () => {
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  fireEvent.click(screen.getByRole('button', { name: '권한 수정' }))
  expect(
    await screen.findByText('쓰기(워크덱 안 작업은 바로 실행, 외부 반영은 승인)')
  ).toBeInTheDocument()
  expect(
    screen.getByText(
      '저장하면 체크된 쓰기 권한이 바로 실행으로 동작하고 저장한 분 이름으로 기록됩니다.'
    )
  ).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: '브랜드 운영 쓰기' })).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: '비밀값 읽기' })).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: '개발 키(wd run)' })).toBeInTheDocument()
  expect(screen.queryByText(/초안 바로 만들기/)).not.toBeInTheDocument()
  for (const gone of ['draft:create', 'slack:write', 'browser:read', 'browser:write'])
    expect(screen.queryByRole('checkbox', { name: gone })).not.toBeInTheDocument()
})

it('쓰기 권한 옆에 부여한 사람 이름을 표시하고, 부여자 없는 기존 쓰기는 다시 저장 안내를 보인다', async () => {
  listWith({
    ...agent,
    scopes: ['sellerhub:write', 'hiring:write'],
    writeGrants: { 'sellerhub:write': { userId: 'u1', at: '2026-11-20T00:00:00Z', name: '에디' } },
  })
  render(<AgentTokensCard />)
  expect(await screen.findByText(/에디님이 부여/)).toBeInTheDocument()
  expect(screen.getByText(/다시 저장하면 바로 실행으로 바뀝니다/)).toBeInTheDocument()
})

it('연동 계정에는 secret:env 선택을 보이지 않는다', async () => {
  listWith({ ...agent, kind: 'integration' })
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  fireEvent.click(screen.getByRole('button', { name: '권한 수정' }))
  await screen.findByText('비밀값')
  expect(screen.queryByRole('checkbox', { name: '개발 키(wd run)' })).not.toBeInTheDocument()
})

it('Workdeck 의견 보내기는 쓰기만 있고, 저장된 feedback:write 는 업무 쓰기 안내에 섞이지 않는다', async () => {
  listWith({ ...agent, scopes: ['feedback:write'] })
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  expect(screen.queryByText(/다시 저장하면 바로 실행으로 바뀝니다/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '권한 수정' }))
  expect(await screen.findByText('Workdeck 의견 보내기')).toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: 'Workdeck 의견 보내기 쓰기' })).toBeChecked()
  expect(
    screen.queryByRole('checkbox', { name: 'Workdeck 의견 보내기 읽기' })
  ).not.toBeInTheDocument()
  expect(screen.queryByText(/다시 저장하면 바로 실행으로 바뀝니다/)).not.toBeInTheDocument()
})

it('모바일 표시 문구 「쓰기」 를 눌러도 해당 업무 쓰기 권한이 저장된다', async () => {
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  fireEvent.click(screen.getByRole('button', { name: '권한 수정' }))
  const box = await screen.findByRole('checkbox', { name: '브랜드 운영 쓰기' })
  fireEvent.click(within(box.closest('label')!).getByText('쓰기'))
  expect(box).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() => expect(fetchMock.mock.calls.some((c) => c[1]?.method === 'PATCH')).toBe(true))
  const patch = fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH')!
  expect(JSON.parse(patch[1].body).scopes).toContain('sellerhub:write')
})

it('에이전트 카드의 메신저 설정을 PATCH 로 저장한다(integration 에는 버튼 없음)', async () => {
  const base = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((url: string, init?: RequestInit) =>
    url.startsWith('/api/spaces/members')
      ? res({
          spaceId: 'sp-1',
          members: [{ userId: 'u1', user: { name: '가나', email: 'a@x.com' } }],
        })
      : url === '/api/spaces/sp-1/agents' && !init?.method
        ? res({ agents: [agent, { ...agent, id: 'in1', name: '연동', kind: 'integration' }] })
        : url === '/api/spaces/sp-1/agents/ag1' && init?.method === 'PATCH'
          ? res({ agent: {} })
          : base(url, init)
  )
  render(<AgentTokensCard />)
  await screen.findByText('테스트 에이전트')
  expect(screen.getAllByRole('button', { name: '메신저 설정' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: '메신저 설정' }))
  fireEvent.change(await screen.findByLabelText('호출어'), { target: { value: 'max' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  await waitFor(() =>
    expect(JSON.parse(fetchMock.mock.calls.find((c) => c[1]?.method === 'PATCH')[1].body)).toEqual({
      callWord: 'max',
    })
  )
})
