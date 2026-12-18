import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkHeartbeat } from './heartbeat.mjs'

const NOW = Date.parse('2026-12-18T03:00:00Z')
const setup = (minAgo) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-'))
  if (minAgo != null) {
    fs.mkdirSync(path.join(stateDir, 'heartbeat'))
    fs.writeFileSync(
      path.join(stateDir, 'heartbeat', 'analyze'),
      new Date(NOW - minAgo * 60_000).toISOString()
    )
  }
  const sent = []
  return { stateDir, sent, slack: async (t) => void sent.push(t) }
}

test('10분 전 → ok', async () => {
  const s = setup(10)
  assert.equal(await checkHeartbeat({ ...s, now: NOW }), 'ok')
  assert.equal(s.sent.length, 0)
})

test('40분 전 → alerted, 같은 날 두 번째 → suppressed', async () => {
  const s = setup(40)
  assert.equal(await checkHeartbeat({ ...s, now: NOW }), 'alerted')
  assert.match(s.sent[0], /40분째 돌지 않습니다/)
  assert.equal(await checkHeartbeat({ ...s, now: NOW + 60_000 }), 'suppressed')
  assert.equal(s.sent.length, 1)
})

test('다음 KST 날에는 다시 알림', async () => {
  const s = setup(40)
  await checkHeartbeat({ ...s, now: NOW })
  assert.equal(await checkHeartbeat({ ...s, now: NOW + 24 * 3600_000 }), 'alerted')
})

test('파일 없음 → alerted', async () => {
  const s = setup(null)
  assert.equal(await checkHeartbeat({ ...s, now: NOW }), 'alerted')
  assert.equal(s.sent.length, 1)
})

test('Slack 전송 실패면 alerted 를 남기지 않고 다음 점검에서 다시 알린다', async () => {
  const s = setup(40)
  const failing = async () => {
    throw new Error('slack-post 실패')
  }
  await assert.rejects(checkHeartbeat({ ...s, slack: failing, now: NOW }))
  assert.equal(fs.existsSync(path.join(s.stateDir, 'heartbeat', 'alerted')), false)
  assert.equal(await checkHeartbeat({ ...s, now: NOW + 60_000 }), 'alerted')
})
