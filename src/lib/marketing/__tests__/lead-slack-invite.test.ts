/** @jest-environment node */
import { postResponseUrl } from '@/lib/slack/client'
import { authorizeOpsOperator } from '@/lib/slack/ops-operator-guard'
import { sendLeadInvite } from '../lead-invite-send'
import { handleLeadInviteButton } from '../lead-slack-invite'

jest.mock('@/lib/slack/client', () => ({ postResponseUrl: jest.fn() }))
jest.mock('@/lib/slack/ops-operator-guard', () => ({ authorizeOpsOperator: jest.fn() }))
jest.mock('../lead-invite-send', () => ({ sendLeadInvite: jest.fn() }))

const LEAD = 'cabcdefghijklmnopqrstuvwx'
const blocks = [
  { type: 'section', block_id: 'lead_info', text: { type: 'mrkdwn', text: '새 신청' } },
  { type: 'actions', block_id: 'lead_actions', elements: [] },
  { type: 'section', block_id: 'evil', text: { type: 'mrkdwn', text: '<http://evil|x>' } },
]
const input = {
  value: LEAD,
  teamId: 'T1',
  channelId: 'CLEAD',
  slackUserId: 'U1',
  responseUrl: 'https://hooks.slack.test/r',
  messageBlocks: blocks,
}
const post = postResponseUrl as jest.Mock
const send = sendLeadInvite as jest.Mock
const guard = authorizeOpsOperator as jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  process.env.LEAD_SLACK_CHANNEL_ID = 'CLEAD'
  post.mockResolvedValue(undefined)
  guard.mockResolvedValue({ userId: 'op' })
  send.mockResolvedValue({ kind: 'sent' })
})

it('lead id 형식이 아니면 조용히 무시', async () => {
  await handleLeadInviteButton({ ...input, value: 'bad' })
  expect(guard).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('채널 env 가 비어 있으면 거부(무응답)', async () => {
  process.env.LEAD_SLACK_CHANNEL_ID = ''
  await handleLeadInviteButton(input)
  expect(guard).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
})

it('다른 채널은 거부', async () => {
  await handleLeadInviteButton({ ...input, channelId: 'COTHER' })
  expect(send).not.toHaveBeenCalled()
})

it('가드 거부 안내는 ephemeral', async () => {
  guard.mockResolvedValue('권한 없음')
  await handleLeadInviteButton(input)
  expect(send).not.toHaveBeenCalled()
  expect(post.mock.calls[0][1]).toMatchObject({ text: '권한 없음', replace_original: false })
})

it('sent → 원 메시지 교체: 우리 블록만 + 상태 블록 + 버튼 유지', async () => {
  await handleLeadInviteButton(input)
  expect(send).toHaveBeenCalledWith({
    leadId: LEAD,
    actorUserId: 'op',
    message: '',
    via: 'slack',
  })
  const body = post.mock.calls[0][1]
  expect(body.replace_original).toBe(true)
  expect(body.blocks.map((b: { block_id: string }) => b.block_id)).toEqual([
    'lead_info',
    'lead_status',
    'lead_actions',
  ])
  expect(body.blocks[1].elements[0].text).toMatch(
    /^✅ 가입 링크 재발송 · <@U1> · \d\d\/\d\d \d\d:\d\d$/
  )
})

it('alreadySent → ephemeral 만, 원 메시지 교체 없음', async () => {
  send.mockResolvedValue({ kind: 'alreadySent' })
  await handleLeadInviteButton(input)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post.mock.calls[0][1]).toMatchObject({
    response_type: 'ephemeral',
    replace_original: false,
  })
})

it('dropped → 교체하되 버튼 제거', async () => {
  send.mockResolvedValue({ kind: 'dropped' })
  await handleLeadInviteButton(input)
  const body = post.mock.calls[0][1]
  expect(body.replace_original).toBe(true)
  expect(body.blocks.map((b: { block_id: string }) => b.block_id)).toEqual([
    'lead_info',
    'lead_status',
  ])
  expect(body.text).toContain('종료된 신청')
})

it('notReleased → ephemeral 만, 원 메시지 교체 없음', async () => {
  send.mockResolvedValue({ kind: 'notReleased' })
  await handleLeadInviteButton(input)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post.mock.calls[0][1]).toMatchObject({
    text: '준비중 업무 신청이라 가입 링크를 보낼 수 없습니다.',
    response_type: 'ephemeral',
    replace_original: false,
  })
})

it('alreadyJoined → ephemeral 만, 원 메시지 교체 없음', async () => {
  send.mockResolvedValue({ kind: 'alreadyJoined' })
  await handleLeadInviteButton(input)
  expect(post).toHaveBeenCalledTimes(1)
  expect(post.mock.calls[0][1]).toMatchObject({
    text: '이미 가입한 이메일이라 가입 링크를 보내지 않습니다.',
    response_type: 'ephemeral',
    replace_original: false,
  })
})

it('recordFailed 안내는 어드민 확인을 알린다', async () => {
  send.mockResolvedValue({ kind: 'recordFailed' })
  await handleLeadInviteButton(input)
  expect(post.mock.calls[0][1].text).toContain('어드민')
})

it('예외 → ephemeral 안내, 로그에 이메일 없음', async () => {
  const err = jest.spyOn(console, 'error').mockImplementation(() => {})
  send.mockRejectedValue(new Error('boom person@example.com'))
  await handleLeadInviteButton(input)
  expect(post.mock.calls[0][1]).toMatchObject({ replace_original: false })
  expect(err).toHaveBeenCalledWith('[lead-invite-slack]', { leadId: LEAD, stage: 'send' })
  expect(JSON.stringify(err.mock.calls)).not.toContain('example.com')
  err.mockRestore()
})

it('response_url 실패는 던지지 않고 로그', async () => {
  const err = jest.spyOn(console, 'error').mockImplementation(() => {})
  post.mockRejectedValue(new Error('slack response_url 500'))
  await expect(handleLeadInviteButton(input)).resolves.toBeUndefined()
  expect(err).toHaveBeenCalledWith('[lead-invite-slack] response_url 실패', {
    leadId: LEAD,
    result: 'sent',
  })
  err.mockRestore()
})
