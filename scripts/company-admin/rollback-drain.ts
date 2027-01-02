/**
 * 회사 관리 롤백 R3. 절차: docs/decks/company-admin/guides/rollback.md
 *   NODE_PATH=node_modules/next/dist/compiled NODE_OPTIONS=--conditions=react-server npx tsx scripts/company-admin/rollback-drain.ts           # dry-run(건수만)
 *   NODE_PATH=node_modules/next/dist/compiled NODE_OPTIONS=--conditions=react-server npx tsx scripts/company-admin/rollback-drain.ts --apply   # 원장으로 옮기고 행 삭제
 * (NODE_PATH·conditions 는 tsx 에서 `server-only` import 를 빈 모듈로 풀기 위한 것)
 * 필요 env: DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY(.env.local)
 */
import { config } from 'dotenv'

config({ path: '.env.local' })

async function main() {
  const apply = process.argv.includes('--apply')
  // env 를 읽은 뒤에 불러온다(prisma 클라이언트가 import 시점에 DATABASE_URL 을 읽는다).
  const { drainCompanyDocuments } = await import('../../src/lib/company-admin/rollback')
  console.log({ apply, ...(await drainCompanyDocuments(apply)) })
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : 'failed')
    process.exit(1)
  }
)
