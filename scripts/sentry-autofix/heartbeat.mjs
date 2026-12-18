#!/usr/bin/env node
// analyze 러너 하트비트 점검: heartbeat/analyze 가 30분 넘게 갱신되지 않으면 Slack 알림(KST 하루 1회). launchd 15분 주기.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultConfig, sh } from './run.mjs'

const STALE_MS = 30 * 60_000
const kstDate = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10)

export async function checkHeartbeat({ stateDir, now, slack }) {
  const dir = path.join(stateDir, 'heartbeat')
  let last = NaN
  try {
    last = Date.parse(fs.readFileSync(path.join(dir, 'analyze'), 'utf8').trim())
  } catch {}
  const age = now - last
  if (age <= STALE_MS) return 'ok'
  const alerted = path.join(dir, 'alerted')
  const today = kstDate(now)
  try {
    if (fs.readFileSync(alerted, 'utf8').trim() === today) return 'suppressed'
  } catch {}
  const min = Number.isFinite(age) ? Math.floor(age / 60_000) : '여러'
  await slack(
    `자동 수정 분석 러너가 ${min}분째 돌지 않습니다 — launchctl list | grep sentry-autofix 확인`
  )
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(alerted, today)
  return 'alerted'
}

const isMain = (() => {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  const cfg = defaultConfig()
  // realDeps().slack 은 실패를 삼키므로, 실패 시 alerted 가 남지 않도록 여기서는 던진다
  const slack = async (text) => {
    const r = sh('slack-post', ['--account', 'karls', '--channel', cfg.slackChannel], {
      input: text,
      timeout: 30_000,
    })
    if (r.status !== 0) throw new Error('slack-post 실패')
  }
  checkHeartbeat({ stateDir: cfg.stateDir, now: Date.now(), slack }).then(
    (r) => console.log(r),
    () => {
      console.error('실행 오류')
      process.exit(1)
    }
  )
}
