import 'server-only'
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/admin/auth'
import { getVerifiedTotpUserIds } from '@/lib/admin/mfa-status'
import type { AdminPermission } from '@/lib/admin/permissions'
import { buildAppUrl } from '@/lib/domain'
import type { Prisma } from '@/generated/prisma/client'

export type OperatorFailCode =
  | 'NOT_FOUND'
  | 'ALREADY_OPERATOR'
  | 'MFA_NOT_ENROLLED'
  | 'ESCALATION'
  | 'SELF_LOCKOUT'
  | 'LAST_OPERATORS_HOLDER'
export type OperatorResult = { ok: true } | { ok: false; code: OperatorFailCode; message: string }
type Fail = Extract<OperatorResult, { ok: false }>

const MESSAGES: Record<OperatorFailCode, string> = {
  NOT_FOUND: '가입된 계정이 없습니다',
  ALREADY_OPERATOR: '이미 운영자입니다',
  MFA_NOT_ENROLLED: `이 계정은 인증 앱 등록이 안 되어 있습니다. 그 계정으로 ${buildAppUrl('/auth/mfa')} 에서 인증 앱을 등록한 뒤 다시 추가하세요`,
  ESCALATION: '내가 가진 권한만 줄 수 있습니다',
  SELF_LOCKOUT: '자기 자신의 운영자 권한 관리 권한은 회수할 수 없습니다',
  LAST_OPERATORS_HOLDER: '운영자 권한 관리 권한을 가진 사람이 최소 1명 있어야 합니다',
}

const fail = (code: OperatorFailCode): Fail => ({ ok: false, code, message: MESSAGES[code] })

// 트랜잭션 롤백용 — 바깥에서 비즈니스 결과로 되돌린다.
class Abort extends Error {
  constructor(readonly result: Fail) {
    super(result.code)
  }
}
const abort = (code: OperatorFailCode): never => {
  throw new Abort(fail(code))
}

// scripts/grant-operator.mjs 와 같은 키 — UI·CLI 변경이 함께 직렬화된다.
async function runLocked(
  actorId: string,
  body: (tx: Prisma.TransactionClient, actorPerms: AdminPermission[]) => Promise<void>
): Promise<OperatorResult> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-operators'))`
        // 락 획득 후 actor 재조회 — 회수된 actor 의 대기 요청 차단
        const actor = await tx.user.findUnique({
          where: { id: actorId },
          select: { platformRole: true, adminPermissions: true },
        })
        if (actor?.platformRole !== 'OPERATOR' || !actor.adminPermissions.includes('OPERATORS')) {
          abort('NOT_FOUND')
        }
        await body(tx, actor!.adminPermissions)
        const holders = await tx.user.count({
          where: { platformRole: 'OPERATOR', adminPermissions: { has: 'OPERATORS' } },
        })
        if (holders === 0) abort('LAST_OPERATORS_HOLDER')
      },
      { timeout: 10_000, maxWait: 10_000 }
    )
    return { ok: true }
  } catch (e) {
    if (e instanceof Abort) return e.result
    throw e
  }
}

// 추가되는 권한은 actor 가 가진 것만. 자기 자신은 빼기만 가능하고 OPERATORS 는 유지해야 한다.
function checkChange(
  actorId: string,
  actorPerms: AdminPermission[],
  targetId: string,
  before: AdminPermission[],
  after: AdminPermission[]
) {
  const added = after.filter((p) => !before.includes(p))
  if (actorId === targetId) {
    if (added.length > 0) abort('ESCALATION')
    if (before.includes('OPERATORS') && !after.includes('OPERATORS')) abort('SELF_LOCKOUT')
  } else if (added.some((p) => !actorPerms.includes(p))) {
    abort('ESCALATION')
  }
}

export async function listOperators() {
  const rows = await prisma.user.findMany({
    where: { platformRole: 'OPERATOR' },
    orderBy: { email: 'asc' },
    select: { id: true, email: true, name: true, adminPermissions: true },
  })
  const enrolled = await getVerifiedTotpUserIds(rows.map((r) => r.id))
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    permissions: r.adminPermissions,
    mfaEnrolled: enrolled?.has(r.id) ?? false,
  }))
}

export async function addOperator(
  actorId: string,
  input: { email: string; permissions: AdminPermission[] }
): Promise<OperatorResult> {
  // 정확 일치 우선. 없으면 lower() 비교(ILIKE 와일드카드 `_`/`%` 회피). 대소문자만 다른 계정이 여럿이면 거부.
  let found = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } })
  if (!found) {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM "User" WHERE lower(email) = lower(${input.email})`
    if (rows.length > 1) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: '같은 이메일(대소문자만 다름) 계정이 여러 개라 정확한 이메일을 입력하세요',
      }
    }
    found = rows[0] ?? null
  }
  if (!found) return fail('NOT_FOUND')
  const targetId = found.id
  // auth 스키마 조회라 락 밖에서 먼저 거른다(락 안에서도 한 번 더 확인). 조회 실패(null)도 미등록으로 본다.
  const enrolled = await getVerifiedTotpUserIds([targetId])
  if (!enrolled?.has(targetId)) return fail('MFA_NOT_ENROLLED')

  return runLocked(actorId, async (tx, actorPerms) => {
    const target = await tx.user.findUnique({
      where: { id: targetId },
      select: { id: true, email: true, platformRole: true },
    })
    if (!target) abort('NOT_FOUND')
    if (target!.platformRole !== null) abort('ALREADY_OPERATOR')
    // 락 안 재확인 — 사전 확인 이후 인증 앱이 해제됐을 수 있다. 실패는 미등록으로 본다.
    const totp = await tx.$queryRaw<{ user_id: string }[]>`
      SELECT user_id FROM auth.mfa_factors
      WHERE status = 'verified' AND factor_type = 'totp' AND user_id = ${targetId}::uuid LIMIT 1`.catch(
      () => []
    )
    if (totp.length === 0) abort('MFA_NOT_ENROLLED')
    checkChange(actorId, actorPerms, targetId, [], input.permissions)
    await tx.user.update({
      where: { id: targetId },
      data: { platformRole: 'OPERATOR', adminPermissions: input.permissions },
    })
    await writeAuditLog(
      actorId,
      'operator.grant',
      'User',
      targetId,
      { email: target!.email, permissions: input.permissions },
      tx
    )
  })
}

async function loadOperatorTarget(tx: Prisma.TransactionClient, targetId: string) {
  const target = await tx.user.findUnique({
    where: { id: targetId },
    select: { platformRole: true, adminPermissions: true },
  })
  if (target?.platformRole !== 'OPERATOR') abort('NOT_FOUND')
  return target!
}

export async function updateOperatorPermissions(
  actorId: string,
  targetId: string,
  permissions: AdminPermission[]
): Promise<OperatorResult> {
  return runLocked(actorId, async (tx, actorPerms) => {
    const before = (await loadOperatorTarget(tx, targetId)).adminPermissions
    checkChange(actorId, actorPerms, targetId, before, permissions)
    await tx.user.update({ where: { id: targetId }, data: { adminPermissions: permissions } })
    await writeAuditLog(
      actorId,
      'operator.permissions.update',
      'User',
      targetId,
      { before, after: permissions },
      tx
    )
  })
}

export async function revokeOperator(actorId: string, targetId: string): Promise<OperatorResult> {
  return runLocked(actorId, async (tx) => {
    const before = (await loadOperatorTarget(tx, targetId)).adminPermissions
    if (actorId === targetId) abort('SELF_LOCKOUT')
    await tx.user.update({
      where: { id: targetId },
      data: { platformRole: null, adminPermissions: [] },
    })
    await writeAuditLog(actorId, 'operator.revoke', 'User', targetId, { before }, tx)
  })
}
