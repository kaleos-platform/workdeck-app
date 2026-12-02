import { postResponseUrl } from '@/lib/slack/client'
import { authorizeOpsOperator } from '@/lib/slack/ops-operator-guard'
import { sendLeadInvite } from '@/lib/marketing/lead-invite-send'

const LEAD_ID = /^c[a-z0-9]{20,32}$/
const OUR_BLOCK_IDS = ['lead_info', 'lead_status', 'lead_actions']

const MESSAGES = {
  alreadySent: '오늘 이미 가입 링크를 보냈습니다.',
  notReleased: '준비중 업무 신청이라 가입 링크를 보낼 수 없습니다.',
  alreadyJoined: '이미 가입한 이메일이라 가입 링크를 보내지 않습니다.',
  notFound: '도입 신청을 찾을 수 없습니다.',
  linkError: '가입 링크를 만들 수 없습니다. 잠시 후 다시 시도해 주세요.',
  mailDisabled: '메일 발송 설정을 확인해 주세요. 발송되지 않았습니다.',
  conflict: '이미 발송 중이거나 같은 날 다른 내용으로 보낸 메일이 있습니다.',
  mailFailed: '가입 링크 재발송 메일 발송에 실패했습니다. 잠시 후 다시 시도해 주세요.',
  recordFailed:
    '메일은 나갔을 수 있으나 기록 저장에 실패했습니다. 어드민 도입 신청 목록에서 마지막 발송 시각을 확인한 뒤 다시 보내세요.',
  unexpected:
    '처리 중 오류가 났습니다. 어드민 도입 신청 목록에서 발송 여부(마지막 발송 시각)를 확인하세요.',
} as const

type Block = { block_id?: string; [key: string]: unknown }

// MM/DD HH:mm (KST)
function kstStamp(now: Date) {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000)
    .toISOString()
    .slice(5, 16)
    .replace('-', '/')
    .replace('T', ' ')
}

// 서명된 payload 의 원 메시지 블록 중 우리가 붙인 block_id 만 남기고 상태 블록을 넣거나 바꾼다.
function rebuildBlocks(
  messageBlocks: unknown[] | undefined,
  statusText: string,
  keepActions: boolean
) {
  const ours = (messageBlocks ?? []).filter(
    (b): b is Block =>
      typeof b === 'object' && b !== null && OUR_BLOCK_IDS.includes((b as Block).block_id as string)
  )
  const info = ours.filter((b) => b.block_id === 'lead_info')
  const actions = keepActions ? ours.filter((b) => b.block_id === 'lead_actions') : []
  const status = {
    type: 'context',
    block_id: 'lead_status',
    elements: [{ type: 'mrkdwn', text: statusText }],
  }
  return [...info, status, ...actions]
}

/**
 * Slack「가입 링크 재발송」버튼 처리(after() 안에서 실행). 결과는 response_url 로 알리고 예외는 던지지 않는다.
 * 가드: 도입 신청 채널(LEAD_SLACK_CHANNEL_ID) → OPS team → 연결된 구성원 → OPERATOR+LEADS → verified TOTP.
 */
export async function handleLeadInviteButton(input: {
  value: string
  teamId?: string
  channelId?: string
  slackUserId?: string
  responseUrl: string
  messageBlocks?: unknown[]
}): Promise<void> {
  const leadId = input.value
  if (!LEAD_ID.test(leadId)) return
  const allowedChannel = process.env.LEAD_SLACK_CHANNEL_ID
  if (!allowedChannel || input.channelId !== allowedChannel || !input.slackUserId) return

  let stage = 'guard'
  const respond = async (body: Record<string, unknown>, result: string) => {
    try {
      await postResponseUrl(input.responseUrl, body)
    } catch {
      console.error('[lead-invite-slack] response_url 실패', { leadId, result })
    }
  }
  const ephemeral = (text: string, result: string) =>
    respond({ text, response_type: 'ephemeral', replace_original: false }, result)

  try {
    const g = await authorizeOpsOperator({
      teamId: input.teamId,
      channelId: input.channelId,
      slackUserId: input.slackUserId,
      permission: 'LEADS',
      verb: '가입 링크 재발송',
      channelAllowed: (id) => id === allowedChannel,
    })
    if (typeof g !== 'object' || g === null) {
      if (g) await ephemeral(g, 'denied')
      return
    }

    stage = 'send'
    const result = await sendLeadInvite({
      leadId,
      actorUserId: g.userId,
      message: '',
      via: 'slack',
    })

    stage = 'respond'
    // 원 메시지 갱신은 claim 승자(sent)와 dropped 만 — 경합 패자의 늦은 응답이 성공 표시를 덮지 않게 한다.
    if (result.kind === 'sent') {
      const text = `✅ 가입 링크 재발송 · <@${input.slackUserId}> · ${kstStamp(new Date())}`
      await respond(
        { replace_original: true, text, blocks: rebuildBlocks(input.messageBlocks, text, true) },
        'sent'
      )
    } else if (result.kind === 'dropped') {
      const text = '종료된 신청이라 보내지 않았습니다'
      await respond(
        { replace_original: true, text, blocks: rebuildBlocks(input.messageBlocks, text, false) },
        'dropped'
      )
    } else {
      await ephemeral(MESSAGES[result.kind], result.kind)
    }
  } catch {
    // 메일 주소 등 신청자 정보는 로그에 넣지 않는다.
    console.error('[lead-invite-slack]', { leadId, stage })
    await ephemeral(MESSAGES.unexpected, 'unexpected')
  }
}
