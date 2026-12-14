import { withCronRun } from '@/lib/cron/with-cron-run'
import { runDeckDataPurge } from '@/lib/billing/data-purge'
import { dailyWithdrawalHousekeeping } from '@/lib/account/withdrawal'
import { sendSystemNotification } from '@/lib/slack/send-notification'

export const runtime = 'nodejs'
export const maxDuration = 300

/**
 * GET /api/cron/deck-data-purge — Vercel cron(매일 01:00 UTC = 10:00 KST).
 * 체험 종료 후 30일 보관이 끝난 미구독 업무 데이터를 파기한다: ① 사전 안내 메일 ② 파기 원장 후보(승인 대기) ③ 승인된 1건 실행.
 * 스위치(둘 다 기본 꺼짐): DATA_PURGE_NOTICE_ENABLED=1 안내 발송, DATA_PURGE_ENABLED=1 실제 삭제.
 * `?dryRun=1` 은 스위치와 무관하게 메일·원장·삭제 없이 판정 결과(공간명·업무·사유·건수)만 돌려준다.
 */
export const GET = withCronRun(
  '/api/cron/deck-data-purge',
  async (request) => {
    const dryRun = request.nextUrl.searchParams.get('dryRun') === '1'
    const purge = await runDeckDataPurge({
      dryRun,
      noticeEnabled: process.env.DATA_PURGE_NOTICE_ENABLED === '1',
      purgeEnabled: process.env.DATA_PURGE_ENABLED === '1',
    })
    // 회원 탈퇴: 삭제 승인 대기 건수 운영 알림 + 3년 지난 보관 해시 파기(하루 1회)
    const withdrawal = dryRun
      ? null
      : await dailyWithdrawalHousekeeping((text) =>
          sendSystemNotification({ blocks: [{ type: 'section', text: { type: 'mrkdwn', text } }], text })
        ).catch(() => null)
    return { ...purge, withdrawal }
  },
  'cron-secret',
  (detail) =>
    (detail.notice as { failed: number }).failed === 0 &&
    !(detail.purge as { lastError?: string }).lastError &&
    (detail.noticeUncertain as number) === 0
)
