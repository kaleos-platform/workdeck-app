import { prisma } from '@/lib/prisma'
import { maskSecrets } from '@/lib/agent/audit'
import { sendSpaceNotification } from '@/lib/slack/send-notification'
import {
  PROVIDER as META,
  fetchAdAccountCurrencies,
  loadMetaCred,
} from '@/lib/agent/integrations/meta-ads'
import {
  PROVIDER as GOOGLE,
  loadGoogleCred,
  verifyGoogleBrands,
} from '@/lib/agent/integrations/google-marketing'
import {
  PROVIDER as NAVER,
  loadNaverCred,
  verifyNaverCred,
} from '@/lib/agent/integrations/naver-searchad'

import {
  CAFE24_REAUTH_MESSAGE,
  Cafe24Error,
  getAccessToken,
  probeOrders,
} from '@/lib/cafe24/client'
import { readCafe24, writeCafe24If } from '@/lib/cafe24/store'
import { readGoogle, writeGoogleIf } from '@/lib/integrations/google-marketing-store'

const CAFE24 = 'cafe24'
// 쇼핑몰 행: 레거시 `cafe24` + 새 `cafe24:<mallId>`. 점검은 행의 config.mallId 로 같은 probe 에 보낸다.
const isCafe24 = (provider: string) => provider === CAFE24 || provider.startsWith(`${CAFE24}:`)
const LABEL: Record<string, string> = {
  [META]: 'Meta 광고',
  [GOOGLE]: 'Google 마케팅',
  [NAVER]: '네이버 검색광고',
}
const CONCURRENCY = 4

// 공급자별 가벼운 점검 — 데이터는 읽지 않고 토큰이 살아 있는지만 본다. 복호화한 id는 audit 에 남긴다.
const PROBES: Record<
  string,
  (spaceId: string, audit: string[], mallId: string | null) => Promise<void>
> = {
  [META]: async (spaceId, audit) => {
    const cred = await loadMetaCred(spaceId, audit)
    await fetchAdAccountCurrencies(cred.secret, cred.config) // 매핑된 광고 계정 조회(통화)
  },
  // 승인 전(needs_auth)은 점검할 게 없어 건너뛴다 — 승인 전 상태가 매일 알림이 되지 않게.
  // 토큰이 있으면 access token 과 브랜드 GA4 속성 조회까지 확인하고, 확인 대기(needs_check)였으면 연결됨으로 올린다.
  [GOOGLE]: async (spaceId, audit) => {
    const cred = await loadGoogleCred(spaceId, audit)
    if (cred.config.status === 'needs_auth' || !cred.secret.refreshToken) return
    await verifyGoogleBrands(cred)
    if (cred.config.status !== 'needs_check') return
    try {
      const cur = await readGoogle(spaceId)
      // 확인한 뒤 토큰·브랜드가 바뀌었으면 승격하지 않는다(다음 점검에서 다시 확인).
      if (
        cur?.config.status === 'needs_check' &&
        cur.secret.refreshToken === cred.secret.refreshToken &&
        JSON.stringify(cur.config.brands) === JSON.stringify(cred.config.brands)
      ) {
        await writeGoogleIf(
          cur,
          cur.secret,
          {
            ...cur.config,
            status: 'connected',
            connectedAt: cur.config.connectedAt ?? new Date().toISOString(),
          },
          true
        )
      }
    } catch {
      // 다음 점검에서 다시 시도한다.
    }
  },
  [NAVER]: async (spaceId, audit) => {
    const cred = await loadNaverCred(spaceId, audit)
    await verifyNaverCred(cred.secret, cred.config)
  },
  // 필요하면 갱신하고 주문 1건을 조회한다. 매일 돌아야 갱신 토큰(2주)이 끊기지 않는다. 승인 전(not_authorized)은 점검할 게 없다.
  [CAFE24]: async (spaceId, audit, mallId) => {
    try {
      audit.push((await getAccessToken(spaceId, mallId)).credentialId)
      await probeOrders(spaceId, mallId)
    } catch (err) {
      if (err instanceof Cafe24Error && err.code === 'not_authorized') return
      // 이미 재승인 대기인 행은 갱신을 다시 시도하지 않고(getAccessToken 이 즉시 던진다) 같은 문구로 처리한다.
      if (err instanceof Cafe24Error && err.code === 'reauth_required') {
        throw new Error(CAFE24_REAUTH_MESSAGE)
      }
      throw err
    }
    // 콜백의 확인 조회만 실패해 needs_auth 로 남은 행: 토큰·조회가 살아 있으면 연결됨으로 올린다(실패해도 무시).
    try {
      const cur = await readCafe24(spaceId, mallId)
      if (cur?.config.status === 'needs_auth' && cur.secret.refreshToken) {
        await writeCafe24If(
          cur,
          cur.secret,
          {
            ...cur.config,
            status: 'connected',
            connectedAt: cur.config.connectedAt ?? new Date().toISOString(),
          },
          true
        )
      }
    } catch {
      // 다음 점검에서 다시 시도한다.
    }
  },
}

// Slack mrkdwn 제어 문자 — 공급자 오류 문구가 멘션·링크로 렌더링되지 않게.
const escapeMrkdwn = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

type Row = {
  id: string
  spaceId: string
  provider: string
  iv: string
  config: unknown
  lastError: string | null
  healthError: string | null
  healthAlertedAt: Date | null
}

const ROW_SELECT = {
  id: true,
  spaceId: true,
  provider: true,
  iv: true,
  config: true,
  lastError: true,
  healthError: true,
  healthAlertedAt: true,
} as const

const emptyResult = (): HealthResult => ({
  checked: 0,
  failed: 0,
  notified: 0,
  errors: 0,
  decryptedCredentialIds: [],
})

export type HealthResult = {
  checked: number
  failed: number
  notified: number
  errors: number
  decryptedCredentialIds: string[]
}

/**
 * 매일 cron — 모든 Space 의 Meta·Google·네이버·카페24 자격증명을 점검한다.
 * 알림 전이는 점검 전용 상태(healthError·healthAlertedAt)로만 판단한다. lastError 는 다른 경로(실행·조회 오류)도 쓰는 진단용이라 쓰지 않는다.
 * - 실패: 아직 알리지 않았으면(healthAlertedAt 없음) 알리고, 보냈을 때만 healthAlertedAt 을 남긴다(채널이 생기면 다음 날 다시 시도).
 * - 성공: 장애를 알렸던 상태면 '복구'를 알린다. 이 점검이 남긴 lastError 만 지운다.
 */
export async function checkCredentialHealth(): Promise<HealthResult> {
  const rows: Row[] = await prisma.spaceCredential.findMany({
    where: {
      OR: [
        { provider: { in: Object.keys(PROBES) } },
        { provider: { startsWith: `${CAFE24}:` } }, // 쇼핑몰 행
      ],
    },
    select: ROW_SELECT,
  })
  const out = emptyResult()
  const queue = [...rows]
  const worker = async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      try {
        await checkOne(row, out)
      } catch (err) {
        // 한 행의 DB·알림 실패가 다른 Space 점검을 막지 않는다.
        out.errors++
        console.error(
          '[credential-health] 행 처리 실패',
          row.id,
          err instanceof Error ? err.message : err
        )
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker))
  return out
}

/** 자격증명 하나만 바로 점검한다(업무를 켠 직후 연결 확인). 판정·알림은 일일 점검과 같다. */
export async function checkCredentialHealthFor(
  spaceId: string,
  provider: string
): Promise<{ found: boolean; failed: boolean }> {
  if (!Object.hasOwn(PROBES, provider)) return { found: false, failed: false }
  const row = await prisma.spaceCredential.findUnique({
    where: { spaceId_provider: { spaceId, provider } },
    select: ROW_SELECT,
  })
  if (!row) return { found: false, failed: false }
  const out = emptyResult()
  // ponytail: 단건 점검은 복호화해도 decryptedCredentialIds 를 남기지 않는다(cron 은 CronRun detail 에 저장).
  // 감사가 필요해지면 ids 를 반환하거나 로그로 남긴다.
  await checkOne(row, out)
  return { found: true, failed: out.failed > 0 }
}

async function checkOne(row: Row, out: HealthResult): Promise<void> {
  const cafe24 = isCafe24(row.provider)
  // 레거시 행도 config.mallId 로 읽는다(없으면 null = 레거시 행 그대로).
  const mallId = cafe24 ? ((row.config as { mallId?: string } | null)?.mallId ?? null) : null
  const label = cafe24
    ? `카페24${mallId ? `(${mallId})` : ''}`
    : (LABEL[row.provider] ?? row.provider)
  let error: string | null = null
  try {
    await PROBES[cafe24 ? CAFE24 : row.provider](row.spaceId, out.decryptedCredentialIds, mallId)
  } catch (err) {
    error = maskSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500)
  }

  // 네이버: 점검 중 키가 새로 저장됐으면(iv 변경) 이전 키의 결과를 버린다.
  // Cafe24·Google probe 는 토큰 갱신·승격 때 스스로 iv 를 바꾸므로 적용하지 않는다.
  // ponytail: 확인과 저장 사이의 좁은 창은 수용 — 저장은 iv 조건이라 덮어쓰지 않고, 알림만 드물게 나갈 수 있다.
  const versioned = row.provider === NAVER
  if (versioned) {
    const same = await prisma.spaceCredential.findFirst({
      where: { id: row.id, iv: row.iv },
      select: { id: true },
    })
    if (!same) return
  }
  out.checked++
  const save = (data: {
    healthError: string | null
    healthAlertedAt: Date | null
    lastVerifiedAt?: Date
    lastError?: string | null
  }) =>
    versioned
      ? prisma.spaceCredential.updateMany({ where: { id: row.id, iv: row.iv }, data })
      : prisma.spaceCredential.update({ where: { id: row.id }, data })

  if (error) {
    out.failed++
    let alertedAt = row.healthAlertedAt
    if (!alertedAt) {
      const sent = await sendSpaceNotification({
        spaceId: row.spaceId,
        text: `:warning: ${label} 연동 점검 실패: ${escapeMrkdwn(error)}\n외부 서비스 연결에서 토큰을 확인하세요. 조회·제안·일일 보고가 멈출 수 있습니다.`,
      })
      if (sent) {
        out.notified++
        alertedAt = new Date()
      }
    }
    await save({ healthError: error, healthAlertedAt: alertedAt, lastError: error })
    return
  }

  if (row.healthAlertedAt) {
    const sent = await sendSpaceNotification({
      spaceId: row.spaceId,
      text: `:white_check_mark: ${label} 연동이 복구되었습니다.`,
    })
    if (sent) out.notified++
  }
  await save({
    healthError: null,
    healthAlertedAt: null,
    lastVerifiedAt: new Date(),
    // 이 점검이 남긴 오류일 때만 지운다(다른 경로의 진단 기록은 남긴다).
    ...(row.healthError && row.lastError === row.healthError ? { lastError: null } : {}),
  })
}
