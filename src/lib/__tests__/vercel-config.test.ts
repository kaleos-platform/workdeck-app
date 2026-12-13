import { existsSync } from 'node:fs'
import vercel from '../../../vercel.json'

describe('vercel.json — agent-jobs-tick', () => {
  const cfg = vercel as {
    functions: Record<string, { maxDuration?: number }>
    crons: Array<{ path: string; schedule: string }>
  }

  it('maxDuration 300초(예산 280초 + 여유 20초)', () => {
    expect(cfg.functions['app/api/cron/agent-jobs-tick/route.ts']?.maxDuration).toBe(300)
  })

  it('5분 주기 cron 이 등록돼 있다', () => {
    expect(cfg.crons).toContainEqual({ path: '/api/cron/agent-jobs-tick', schedule: '*/5 * * * *' })
  })

  it('라우트 파일이 있고 함수 경로가 실제 파일을 가리킨다', () => {
    expect(existsSync('app/api/cron/agent-jobs-tick/route.ts')).toBe(true)
  })
})
