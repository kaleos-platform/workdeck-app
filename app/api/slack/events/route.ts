/**
 * POST /api/slack/events
 * Slack Events API 엔드포인트.
 *  - url_verification 핸드셰이크
 *  - app_mention·message 이벤트 → 수신함에 event_id 로 멱등 기록 → 응답 후(after) 처리
 *
 * 규약(중요):
 *  - Slack 3초 데드라인: 기록만 동기로 하고 본 처리는 after()로 미뤄 즉시 200 반환.
 *  - 수신함 기록이 실패하면 500 을 돌려 Slack 이 재시도하게 한다(이벤트 유실 방지).
 *  - x-slack-retry-num 재시도도 같은 경로를 탄다. 이미 기록된 event_id 면 no-op.
 *  - 그 밖의 경우는 200(서명 실패만 401).
 */
import { NextRequest, NextResponse } from 'next/server'
import { after } from 'next/server'
import { verifySlackSignature } from '@/lib/slack/verify'
import { hasAgentThread, hasCallWordCandidate, threadCompatOn } from '@/lib/agent/turns/gate'
import { processInbox, recordInboxEvent } from '@/lib/agent/turns/inbox'
import type { InboundEvent } from '@/lib/agent/turns/inbound'
import type { SlackFileRef } from '@/lib/agent/turns/context'

export const runtime = 'nodejs'

const PROCESS_BUDGET_MS = 280_000

interface SlackEventCallback {
  type?: string
  team_id?: string
  event_id?: string
  event?: {
    type?: string
    subtype?: string
    bot_id?: string
    user?: string
    text?: string
    channel?: string
    ts?: string
    thread_ts?: string
    files?: SlackFileRef[]
  }
}

export async function POST(req: NextRequest) {
  const start = Date.now()
  // 서명은 raw body 바이트 위에서 검증해야 하므로 먼저 text로 읽는다.
  const rawBody = await req.text()
  const ok = verifySlackSignature({
    signingSecret: process.env.SLACK_SIGNING_SECRET ?? '',
    timestamp: req.headers.get('x-slack-request-timestamp'),
    rawBody,
    signature: req.headers.get('x-slack-signature'),
  })
  if (!ok) return NextResponse.json({ message: '서명 검증 실패' }, { status: 401 })

  let payload: SlackEventCallback & { challenge?: string }
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ message: '잘못된 요청 본문' }, { status: 400 })
  }

  // Events API 등록 시 1회 핸드셰이크.
  if (payload.type === 'url_verification') {
    return NextResponse.json({ challenge: payload.challenge })
  }

  if (payload.type !== 'event_callback' || !payload.event_id) return NextResponse.json({ ok: true })
  const ev = payload.event
  const teamId = payload.team_id
  if (!ev || !teamId || ev.bot_id || !ev.user || !ev.channel || !ev.ts) {
    return NextResponse.json({ ok: true })
  }

  let kind: InboundEvent['kind']
  try {
    if (ev.type === 'app_mention') {
      kind = 'mention'
    } else if (
      ev.type === 'message' &&
      (ev.subtype === undefined || ev.subtype === 'file_share') &&
      ((await hasCallWordCandidate(teamId, ev.text ?? '')) ||
        // 호출어 없는 스레드 답글: 요청자가 이미 에이전트에게 연 스레드면 받는다(Job 허용 여부는 inbound 가 거른다).
        (threadCompatOn() &&
          ev.thread_ts !== undefined &&
          (await hasAgentThread(teamId, ev.channel, ev.thread_ts, ev.user))))
    ) {
      kind = 'message'
    } else {
      return NextResponse.json({ ok: true })
    }
  } catch (err) {
    // 후보 조회 실패도 기록 실패와 같이 500 으로 Slack 재시도를 유도한다(이벤트 유실 방지).
    console.error('[slack] 호출어 후보 조회 실패:', err)
    return NextResponse.json({ ok: false }, { status: 500 })
  }

  try {
    const { id, inserted } = await recordInboxEvent({
      eventId: payload.event_id,
      teamId,
      kind,
      event: {
        teamId,
        kind,
        channel: ev.channel,
        user: ev.user,
        text: ev.text ?? '',
        ts: ev.ts,
        ...(ev.thread_ts ? { threadTs: ev.thread_ts } : {}),
        ...(ev.files ? { files: ev.files } : {}),
      },
    })
    if (inserted) {
      after(() =>
        processInbox(id, { endsAt: start + PROCESS_BUDGET_MS }).catch((err) =>
          console.error('[slack] 수신함 처리 에러:', err)
        )
      )
    }
  } catch (err) {
    console.error('[slack] 수신함 기록 실패:', err)
    return NextResponse.json({ ok: false }, { status: 500 }) // Slack 재시도
  }
  return NextResponse.json({ ok: true })
}
