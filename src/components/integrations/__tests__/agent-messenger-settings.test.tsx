import { fireEvent, render, screen } from '@testing-library/react'
import {
  AgentMessengerSettings,
  type MessengerAgent,
  type MessengerMember,
} from '../agent-messenger-settings'

const agent: MessengerAgent = {
  id: 'ag1',
  name: '맥스',
  executor: 'workdeck',
  persona: null,
  model: null,
  callWord: null,
  iconUrl: null,
  restrictMembers: false,
  allowedUserIds: [],
}
const members: MessengerMember[] = [
  { userId: 'u1', user: { name: '가나', email: 'a@x.com' } },
  { userId: 'u2', user: { name: null, email: 'b@x.com' } },
]
const setup = (over: Partial<MessengerAgent> = {}) => {
  const onSave = jest.fn()
  render(
    <AgentMessengerSettings
      agent={{ ...agent, ...over }}
      members={members}
      pending={false}
      error={null}
      onClose={jest.fn()}
      onSave={onSave}
    />
  )
  return onSave
}

it('구성원 제한을 켜고 아무도 고르지 않으면 경고하고, 저장 body 는 {restrictMembers:true, allowedUserIds:[]}', () => {
  const onSave = setup()
  expect(screen.queryByText(/아무도 사용할 수 없음/)).toBeNull()
  fireEvent.click(screen.getByLabelText('선택한 구성원만 사용'))
  expect(screen.getByText(/아무도 사용할 수 없음/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledWith({ restrictMembers: true, allowedUserIds: [] })
})

it('모두 해제: 허용 목록이 있던 에이전트의 구성원을 전부 끄면 빈 목록을 보낸다', () => {
  const onSave = setup({ restrictMembers: true, allowedUserIds: ['u1'] })
  fireEvent.click(screen.getByLabelText('가나'))
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledWith({ restrictMembers: true, allowedUserIds: [] })
})

it('바뀐 항목만 보낸다(호출어 공백→null, 실행기·제한은 제외)', () => {
  const onSave = setup({ callWord: 'old' })
  fireEvent.change(screen.getByLabelText('호출어'), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText('페르소나'), { target: { value: '친절하게' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledWith({ callWord: null, persona: '친절하게' })
})

it('hermes 면 페르소나·모델 칸을 끄고 안내를 보여 준다', () => {
  setup({ executor: 'hermes' })
  expect(screen.getByText(/Hermes 설정 사용/)).toBeInTheDocument()
  expect(screen.getByLabelText('페르소나')).toBeDisabled()
  expect(screen.getByLabelText('모델')).toBeDisabled()
})

it('이미 hermes 인 에이전트를 저장하면 body 에 persona·model 이 없다', () => {
  const onSave = setup({ executor: 'hermes', persona: '옛', model: 'm', callWord: 'old' })
  fireEvent.change(screen.getByLabelText('호출어'), { target: { value: 'new' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledWith({ callWord: 'new' })
})

it('탈퇴한 구성원 id 는 허용 목록에서 빼고 보낸다(저장이 400 나지 않게)', () => {
  const onSave = setup({ restrictMembers: true, allowedUserIds: ['u1', 'gone'] })
  // 바꾼 게 없으면(걸러낸 목록 기준) 아무것도 보내지 않고 닫는다
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('b@x.com'))
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledWith({ restrictMembers: true, allowedUserIds: ['u1', 'u2'] })
})

const NOTICE = 'Hermes 연결기 설치 후 사용할 수 있습니다'

it('I3: workdeck 에이전트는 Hermes 를 고를 수 없고 안내가 보인다', () => {
  const onSave = setup({ persona: '옛 페르소나' })
  expect(screen.getByText(NOTICE)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('combobox', { name: '실행기' }))
  const opt = screen.getByRole('option', { name: 'Hermes' })
  expect(opt).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(opt)
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' })
  fireEvent.change(screen.getByLabelText('페르소나'), { target: { value: '바꾼 값' } })
  fireEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(onSave).toHaveBeenCalledWith({ persona: '바꾼 값' })
})

it('I3: 이미 hermes 인 에이전트는 선택된 채 같은 안내를 보여 준다', () => {
  setup({ executor: 'hermes' })
  expect(screen.getByText(NOTICE)).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: '실행기' })).toHaveTextContent('Hermes')
})
