import { readFileSync } from 'node:fs'
import path from 'node:path'

// 매니페스트에 추가한 bot scope 를 설치 요청(SLACK_SCOPES)에 빠뜨리면 재설치해도 권한이 안 생긴다(2026-12-09 사고).
const root = path.resolve(__dirname, '../../../../../..')
const read = (p: string) => readFileSync(path.join(root, p), 'utf8')

it('매니페스트의 bot scope 가 모두 설치 요청 scope 에 있다', () => {
  const manifest = read('docs/agent/slack-app-manifest.yml')
  const bot = manifest.split(/\n\s*bot:\n/)[1].split(/\n\S|\n\n/)[0]
  const manifestScopes = [...bot.matchAll(/^\s*-\s*([\w:.-]+)/gm)].map((m) => m[1])
  const route = read('app/api/slack/oauth/install/route.ts')
  const requested = route.match(/SLACK_SCOPES =\s*'([^']+)'/)![1].split(',')
  expect(manifestScopes.length).toBeGreaterThan(5)
  expect(manifestScopes.filter((s) => !requested.includes(s))).toEqual([])
})
