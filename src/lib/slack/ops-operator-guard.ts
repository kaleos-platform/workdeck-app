import { prisma } from '@/lib/prisma'
import { getVerifiedTotpUserIds } from '@/lib/admin/mfa-status'
import { resolveSlackMember } from '@/lib/slack/member-link'
import { OPS_SPACE_ID } from '@/lib/slack/send-notification'
import { findTeamInstallationForSpace } from '@/lib/slack/tenant'
import { decryptBotToken } from '@/lib/slack/token-crypto'

export type OpsOperatorGuardInput = {
  teamId?: string
  channelId?: string
  slackUserId?: string
  /** 필요한 어드민 메뉴 권한 */
  permission: 'ERRORS' | 'LEADS'
  /** 안내문에 쓰는 동사("승인"·"요청"·"안내 메일 발송") */
  verb: string
  /** 버튼을 누른 채널이 허용된 곳인지 */
  channelAllowed: (channelId: string) => Promise<boolean> | boolean
}

const PERMISSION_LABEL = { ERRORS: '오류', LEADS: '도입 신청' } as const

/**
 * Slack 버튼 공통 가드: OPS 설치 team → 허용 채널 → 연결된 구성원 → OPERATOR+지정 권한 → 2단계 인증 등록.
 * 통과하면 { userId }, 아니면 안내문(또는 조용히 무시 null).
 */
export async function authorizeOpsOperator(
  input: OpsOperatorGuardInput
): Promise<{ userId: string } | string | null> {
  const { teamId, channelId, slackUserId, permission, verb } = input
  if (!teamId || !channelId || !slackUserId) return null
  const installation = await findTeamInstallationForSpace(OPS_SPACE_ID, teamId)
  if (!installation) return null
  if (!(await input.channelAllowed(channelId))) return null

  const member = await resolveSlackMember({
    spaceId: OPS_SPACE_ID,
    teamId,
    slackUserId,
    getBotToken: () => decryptBotToken(installation.botToken, installation.botTokenIv),
  })
  if (!member) {
    return `워크덱 구성원과 Slack 연결이 없어 ${verb}할 수 없습니다. 관리자에게 Slack 연결을 요청하세요.`
  }

  const user = await prisma.user.findUnique({
    where: { id: member.userId },
    select: { platformRole: true, adminPermissions: true },
  })
  if (user?.platformRole !== 'OPERATOR' || !user.adminPermissions.includes(permission)) {
    return `${PERMISSION_LABEL[permission]} 권한이 있는 운영자만 ${verb}할 수 있습니다.`
  }
  // Slack 경로는 웹 aal2 를 볼 수 없어 최소한 verified TOTP 등록 여부를 본다. 조회 실패(null)도 거부.
  const totp = await getVerifiedTotpUserIds([member.userId])
  if (!totp?.has(member.userId)) return `2단계 인증을 등록한 운영자만 ${verb}할 수 있습니다.`
  return { userId: member.userId }
}
