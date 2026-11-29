#!/usr/bin/env node
// 운영자(OPERATOR) 지정 도구 (CLI). DATABASE_URL 환경변수 필요 — prod는 `vercel env pull` 후 실행.
// 운영자 지정은 UI(/admin/operators)가 기본이고, 이 스크립트는 잠김 복구용 비상 경로다.
// grant 는 전체 메뉴 권한까지 부여하고, revoke 는 권한도 함께 비운다. 둘 다 같은 트랜잭션에서 AdminAuditLog 를 남긴다.
//
// 사용법:
//   node scripts/grant-operator.mjs grant <email> --reason "<사유>"             # 운영자 부여(전체 권한)
//   node scripts/grant-operator.mjs revoke <email> --reason "<사유>" [--force]  # 운영자 회수(마지막 OPERATORS 보유자면 --force 필요)
//   node scripts/grant-operator.mjs list                                       # 현재 운영자 목록(권한 포함)
import 'dotenv/config'
import { config } from 'dotenv'
import os from 'node:os'
import pg from 'pg'

config({ path: '.env.local', override: false })

const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL
if (!connectionString) {
  console.error('DATABASE_URL 또는 DIRECT_URL 환경변수가 필요합니다')
  process.exit(1)
}

const client = new pg.Client({
  connectionString,
  ssl: { rejectUnauthorized: false },
})

const [cmd, ...rawArgs] = process.argv.slice(2)
const force = rawArgs.includes('--force')
const reasonIdx = rawArgs.indexOf('--reason')
const reason = reasonIdx >= 0 ? rawArgs[reasonIdx + 1] : undefined
const [email] = rawArgs.filter(
  (a, i) => !a.startsWith('--') && (reasonIdx < 0 || i !== reasonIdx + 1)
)

// 부여/회수 + 감사 로그를 한 트랜잭션으로. fn 은 대상 사용자 row 를 받아 변경을 수행한다.
async function inTx(action, fn) {
  if (!email) throw new Error('email이 필요합니다')
  if (!reason?.trim()) throw new Error('--reason "<사유>" 가 필요합니다')
  await client.query('BEGIN')
  try {
    // OPERATORS 보유자 집합을 직렬화(동시 revoke 로 0명이 되는 경합 방지)
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['admin-operators'])
    const u = await client.query(
      `SELECT id, email, "adminPermissions"::text[] AS perms FROM "User" WHERE email = $1 FOR UPDATE`,
      [email]
    )
    if (u.rowCount === 0) throw new Error(`사용자 ${email} 없음`)
    const user = u.rows[0]
    await fn(user)
    await client.query(
      `INSERT INTO "AdminAuditLog" (id, "actorUserId", action, "targetType", "targetId", meta)
       VALUES (gen_random_uuid()::text, $1, $2, 'User', $1, $3::jsonb)`,
      [user.id, action, JSON.stringify({ via: 'cli', reason, osUser: os.userInfo().username })]
    )
    await client.query('COMMIT')
    return user
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  }
}

async function main() {
  await client.connect()

  switch (cmd) {
    case 'grant': {
      const user = await inTx('operator.grant.cli', (u) =>
        client.query(
          `UPDATE "User" SET "platformRole" = 'OPERATOR'::"PlatformRole",
             "adminPermissions" = enum_range(NULL::"AdminPermission") WHERE id = $1`,
          [u.id]
        )
      )
      console.log(`✔ ${email} (${user.id}) → OPERATOR 부여(전체 권한)`)
      break
    }

    case 'revoke': {
      const user = await inTx('operator.revoke.cli', async (u) => {
        if (u.perms.includes('OPERATORS')) {
          const o = await client.query(
            `SELECT count(*)::int AS n FROM "User"
             WHERE "platformRole" = 'OPERATOR'::"PlatformRole" AND 'OPERATORS' = ANY("adminPermissions") AND id <> $1`,
            [u.id]
          )
          if (o.rows[0].n === 0 && !force) {
            throw new Error('마지막 OPERATORS 권한 보유자입니다. 정말 회수하려면 --force')
          }
        }
        await client.query(
          `UPDATE "User" SET "platformRole" = NULL, "adminPermissions" = '{}' WHERE id = $1`,
          [u.id]
        )
      })
      console.log(`✔ ${email} (${user.id}) → OPERATOR 회수`)
      break
    }

    case 'list': {
      const r = await client.query(
        `SELECT id, email, name, "adminPermissions"::text[] AS permissions, "createdAt" FROM "User" WHERE "platformRole" = 'OPERATOR'::"PlatformRole"
         ORDER BY "createdAt" ASC`
      )
      console.log('\n── 운영자 목록 ──')
      console.table(
        r.rows.map(({ permissions, ...o }) => ({
          ...o,
          permissionCount: permissions.length,
          permissions: permissions.join(','),
        }))
      )
      break
    }

    default:
      console.error('알 수 없는 명령. grant|revoke|list')
      process.exit(1)
  }
}

main()
  .catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
  .finally(() => client.end())
