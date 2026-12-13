import 'server-only'
import { CONTACT_EMAIL } from '@/lib/marketing/company'
import { buildAdminUrl, buildAppUrl } from '@/lib/domain'
import { sendEmail } from '@/lib/email/send'
import { prisma } from '@/lib/prisma'
import { postMessage } from '@/lib/slack/client'
import { OPS_SPACE_ID } from '@/lib/slack/send-notification'
import { decryptBotToken } from '@/lib/slack/token-crypto'
import { emailBlocks, renderEmail } from '@/lib/email/layout'

// 도입 신청 알림 — 실패해도 신청 접수는 성공이어야 하므로 호출 측에서 allSettled 로 묶는다.
// 리드는 전용 웹훅 채널로 보낸다(sendSystemNotification 은 운영 Space 채널용).

export type LeadNotifyInput = {
  leadId: string
  deck: string
  deckName: string
  name: string
  phone: string
  email: string
  companyName: string
  position: string
  employeeCount: string
}

const TIMEOUT_MS = 5000
const ADMIN_LEADS_URL = buildAdminUrl('/admin/leads')
// preview·로컬 신청은 운영 채널·메일에서 구분되도록 제목 앞에 환경을 붙인다
const ENV_PREFIX =
  process.env.VERCEL_ENV === 'production'
    ? ''
    : `[${(process.env.VERCEL_ENV ?? 'local').toUpperCase()}] `

// 운영 수신 주소 — 운영 알림 수신처이자 신청자 메일의 회신 주소
const OPS_ADDRESS = () => process.env.LEAD_NOTIFY_TO ?? 'hello@workdeck.work'

function escapeSlack(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// 010-****-5678 — 전체 번호는 어드민 화면에서만 본다
function maskPhone(phone: string) {
  return phone.length === 11 ? `${phone.slice(0, 3)}-****-${phone.slice(7)}` : '****'
}

// 버튼 달린 알림 — 운영 Workdeck 봇으로 발송. 조건 미충족·발송 실패면 false(웹훅 폴백).
async function postWithResendButton(lead: LeadNotifyInput, text: string): Promise<boolean> {
  const channel = process.env.LEAD_SLACK_CHANNEL_ID
  if (process.env.VERCEL_ENV !== 'production' || !channel) return false
  try {
    const installation = await prisma.slackInstallation.findUnique({
      where: { spaceId: OPS_SPACE_ID },
      select: { botToken: true, botTokenIv: true },
    })
    if (!installation) return false
    const res = await postMessage(decryptBotToken(installation.botToken, installation.botTokenIv), {
      channel,
      text,
      blocks: [
        { type: 'section', block_id: 'lead_info', text: { type: 'mrkdwn', text } },
        {
          type: 'actions',
          block_id: 'lead_actions',
          elements: [
            {
              type: 'button',
              action_id: 'lead_invite_send',
              value: lead.leadId,
              style: 'primary',
              text: { type: 'plain_text', text: '가입 링크 재발송' },
              // 신청자 입력은 넣지 않는다 — 고정 문구
              confirm: {
                title: { type: 'plain_text', text: '가입 링크 재발송' },
                text: {
                  type: 'plain_text',
                  text: '이 신청자에게 가입 링크를 다시 보낼까요? 신청 상태는 바뀌지 않습니다.',
                },
                confirm: { type: 'plain_text', text: '재발송' },
                deny: { type: 'plain_text', text: '취소' },
              },
            },
          ],
        },
      ],
    })
    // 봇 미초대(not_in_channel) 같은 설정 오류가 폴백 뒤에 숨지 않게 남긴다
    if (!res.ok) console.warn('[leads] 봇 알림 실패 — 웹훅 폴백:', res.error)
    return res.ok
  } catch (err) {
    console.warn('[leads] 봇 알림 에러 — 웹훅 폴백:', (err as Error)?.message)
    return false
  }
}

export async function notifySlack(lead: LeadNotifyInput, opts: { canResend: boolean }) {
  const url = process.env.LEAD_SLACK_WEBHOOK_URL
  const text = [
    `${ENV_PREFIX}:inbox_tray: 새 도입 신청 (${escapeSlack(lead.deckName)})`,
    `회사: ${escapeSlack(lead.companyName)} (${escapeSlack(lead.employeeCount)})`,
    `담당자: ${escapeSlack(lead.name)} / ${escapeSlack(lead.position)}`,
    `이메일: ${escapeSlack(lead.email)}`,
    `연락처: ${maskPhone(lead.phone)}`,
    `관리: ${ADMIN_LEADS_URL}`,
  ].join('\n')
  // 재발송할 수 없는 신청(준비중 업무 + 가입자·운영 중 업무 없음)은 버튼 없이 웹훅 텍스트로만 알린다.
  if (opts.canResend && (await postWithResendButton(lead, text))) return
  if (!url) return
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, unfurl_links: false, unfurl_media: false }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`slack webhook ${res.status}`)
}

export async function notifyEmail(lead: LeadNotifyInput) {
  const rows: Array<[string, string]> = [
    ['업무', lead.deckName],
    ['회사명', lead.companyName],
    ['직원 수', lead.employeeCount],
    ['이름', lead.name],
    ['직책', lead.position],
    ['이메일', lead.email],
    ['휴대폰', maskPhone(lead.phone)],
  ]
  const html = renderEmail({
    preheader: `${lead.companyName} · ${lead.deckName}`,
    header: { kind: 'workdeck', label: '운영 알림' },
    body: [
      emailBlocks.heading('새 도입 신청'),
      emailBlocks.details(rows),
      emailBlocks.button('어드민에서 보기', ADMIN_LEADS_URL),
    ],
    footer: ['운영자에게만 발송되는 내부 알림입니다.'],
  })
  const text = [
    '새 도입 신청',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    `어드민에서 보기: ${ADMIN_LEADS_URL}`,
  ].join('\n')
  await sendEmail({
    from: process.env.LEAD_NOTIFY_FROM ?? 'Workdeck <noreply@workdeck.work>',
    to: OPS_ADDRESS(),
    subject: `${ENV_PREFIX}[도입 신청] ${lead.companyName} (${lead.deckName})`,
    html,
    text,
  })
}

/** KST 날짜(YYYY-MM-DD) — 같은 주소·업무 확인 메일을 하루 1통으로 묶는 멱등 키에 쓴다 */
function kstDate(now: Date) {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/**
 * 신청자 접수 확인 메일. 누구나 남의 주소를 넣을 수 있으므로 신청자가 입력한 글(이름·회사명 등)은
 * 한 글자도 넣지 않는다 — 워크덱 발신 메일에 임의 문구(피싱 URL 등)가 실리는 것을 막는다.
 * 본문은 업무명(서버 값)과 공개 여부만으로 정해지고, 같은 주소·업무는 Resend 멱등 키로 하루 1통.
 * 공개 여부(released)는 호출 측이 서버에서 판정한다.
 */
export async function notifyApplicant(
  lead: Pick<LeadNotifyInput, 'deck' | 'deckName' | 'email'>,
  opts: { released: boolean; signupUrl?: string; runningDecks?: string[]; now?: Date }
) {
  const startUrl = opts.signupUrl
  const kind = opts.released ? '도입 신청' : '출시 알림 신청'
  const next = opts.released
    ? '담당자가 확인한 뒤 이 메일 주소로 이용 방법을 안내드립니다.'
    : '업무가 출시되면 이 메일 주소로 가장 먼저 알려드립니다.'
  const title = `${lead.deckName} ${kind}이 접수됐습니다`
  // 준비중 + 미가입(가입 링크 있음) + 운영 중 업무 ≥1 — 출시 알림 접수 + 가입 안내
  const runningDecks = opts.runningDecks ?? []
  const joinInvite = !opts.released && !!startUrl && runningDecks.length > 0
  const intro = joinInvite
    ? `워크덱에 관심 가져 주셔서 감사합니다. 신청하신 ${lead.deckName} 업무는 이용할 수 있게 되면 이 메일 주소로 알려드립니다.`
    : `워크덱에 관심 가져 주셔서 감사합니다. ${next}`
  const joinNotice = `지금 가입하시면 운영 중인 업무(${runningDecks.join('·')})를 바로 이용할 수 있어요.`
  const html = renderEmail({
    preheader: title,
    header: { kind: 'workdeck', label: kind },
    body: [
      emailBlocks.heading(title),
      emailBlocks.paragraph(intro),
      ...(joinInvite
        ? [
            emailBlocks.paragraph(joinNotice),
            emailBlocks.paragraph('신청한 이 이메일로 가입해 주세요.', { muted: true }),
            emailBlocks.button('가입하기', startUrl),
          ]
        : []),
      ...(opts.released && startUrl
        ? [
            emailBlocks.paragraph(
              '신청한 이메일로 가입해 주세요. 가입 후 곧장 시작할 수 있습니다.',
              { muted: true }
            ),
            emailBlocks.button('바로 시작하기', startUrl),
          ]
        : []),
    ],
    footer: [
      '문의는 이 메일에 회신해 주세요.',
      '본인이 신청하지 않았다면 이 메일은 무시하셔도 됩니다.',
    ],
  })
  const text = [
    title,
    '',
    intro,
    ...(joinInvite
      ? ['', joinNotice, '', '신청한 이 이메일로 가입해 주세요.', `가입하기: ${startUrl}`]
      : []),
    ...(opts.released && startUrl
      ? ['', '신청한 이메일로 가입해 주세요.', `바로 시작하기: ${startUrl}`]
      : []),
    '',
    '문의는 이 메일에 회신해 주세요. 본인이 신청하지 않았다면 이 메일은 무시하셔도 됩니다.',
  ].join('\n')
  await sendEmail({
    from: process.env.LEAD_NOTIFY_FROM ?? 'Workdeck <noreply@workdeck.work>',
    to: lead.email,
    replyTo: CONTACT_EMAIL,
    subject: `${ENV_PREFIX}[워크덱] ${title}`,
    html,
    text,
    // email 은 검증 스키마에서 이미 소문자·trim 처리된다
    idempotencyKey: `lead-confirm:${lead.deck}:${lead.email}:${kstDate(opts.now ?? new Date())}`,
  })
}

/**
 * 이미 가입한 주소가 공개 업무에 도입 신청했을 때의 로그인 안내 메일(리드는 만들지 않는다).
 * 입력값은 넣지 않는다. 멱등 키는 접수 확인 메일과 같아 하루 1통으로 묶인다.
 * resend: 만료된 가입 링크에서 「새 링크 받기」를 누른 가입자용 문구(가입 링크 대신). 하루 1통.
 */
export async function notifyRegisteredApplicant(
  lead: Pick<LeadNotifyInput, 'deck' | 'deckName' | 'email'>,
  opts?: { now?: Date; resend?: boolean }
) {
  const resend = Boolean(opts?.resend)
  const title = resend
    ? '워크덱에 이미 가입한 이메일입니다'
    : `${lead.deckName} 도입 신청을 확인했습니다`
  const body = '이 이메일은 이미 워크덱에 가입돼 있어요. 로그인하면 바로 이용할 수 있습니다.'
  const intro = resend
    ? `새 가입 링크를 요청하셨는데, ${body}`
    : `워크덱에 관심 가져 주셔서 감사합니다. ${body}`
  const loginUrl = buildAppUrl('/login?redirectTo=%2Fmy-deck')
  const html = renderEmail({
    preheader: title,
    header: { kind: 'workdeck', label: resend ? '로그인 안내' : '도입 신청' },
    body: [
      emailBlocks.heading(title),
      emailBlocks.paragraph(intro),
      emailBlocks.button('로그인하기', loginUrl),
    ],
    footer: [
      '문의는 이 메일에 회신해 주세요.',
      '본인이 신청하지 않았다면 이 메일은 무시하셔도 됩니다.',
    ],
  })
  const text = [
    title,
    '',
    intro,
    '',
    `로그인하기: ${loginUrl}`,
    '',
    '문의는 이 메일에 회신해 주세요. 본인이 신청하지 않았다면 이 메일은 무시하셔도 됩니다.',
  ].join('\n')
  await sendEmail({
    from: process.env.LEAD_NOTIFY_FROM ?? 'Workdeck <noreply@workdeck.work>',
    to: lead.email,
    replyTo: CONTACT_EMAIL,
    subject: `${ENV_PREFIX}[워크덱] ${title}`,
    html,
    text,
    idempotencyKey: `${resend ? 'lead-login' : `lead-confirm:${lead.deck}`}:${lead.email}:${kstDate(opts?.now ?? new Date())}`,
  })
}
