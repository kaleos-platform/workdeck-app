/** 서류 목록·버전 체인 규칙과 응답 형태 — API 와 MCP 가 같이 쓰는 순수 함수. */
import { z } from 'zod'
import type { CompanyDocument } from '@/generated/prisma/client'
import { CompanyDocumentKind } from '@/generated/prisma/enums'

type Link = { id: string; supersedesId: string | null }

export const documentKindSchema = z.enum(
  Object.values(CompanyDocumentKind) as [CompanyDocumentKind, ...CompanyDocumentKind[]]
)
export const titleSchema = z.string().trim().min(1).max(100)
export const memoSchema = z.string().trim().max(500)
export const dateSchema = z.iso.date()

export const toDate = (ymd: string | null | undefined) =>
  ymd ? new Date(`${ymd}T00:00:00Z`) : ymd === null ? null : undefined

/**
 * ACTIVE 행만 받아 다른 ACTIVE 가 잇지 않은 최신 버전을 돌려준다(PENDING 새 버전은 현재 버전을 가리지 않는다).
 */
export function latestVersions<T extends Link>(active: T[]): (T & { version: number })[] {
  const byId = new Map(active.map((d) => [d.id, d]))
  const superseded = new Set(active.map((d) => d.supersedesId))
  return active
    .filter((d) => !superseded.has(d.id))
    .map((d) => {
      let version = 1
      for (let p = d.supersedesId; p && byId.has(p); p = byId.get(p)!.supersedesId) version++
      return { ...d, version }
    })
}

/** id 가 속한 버전 체인 전체(이전·이후 모두). */
export function versionChain<T extends Link>(rows: T[], id: string): T[] {
  const byId = new Map(rows.map((d) => [d.id, d]))
  let root = byId.get(id)
  if (!root) return []
  while (root.supersedesId && byId.has(root.supersedesId)) root = byId.get(root.supersedesId)!
  const chain = [root]
  for (let i = 0; i < chain.length; i++) {
    chain.push(...rows.filter((d) => d.supersedesId === chain[i].id))
  }
  return chain
}

/** 제목·메모 부분 일치. 권한 없는 사람의 검색은 민감 서류의 메모를 보지 않는다. */
export function matchesQuery(
  doc: { title: string; memo: string | null; sensitive: boolean },
  q: string,
  canSeeSensitive: boolean
) {
  const needle = q.toLocaleLowerCase()
  if (!needle) return true
  if (doc.title.toLocaleLowerCase().includes(needle)) return true
  if (doc.sensitive && !canSeeSensitive) return false
  return !!doc.memo?.toLocaleLowerCase().includes(needle)
}

const ymd = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null

export type DocumentDto = {
  id: string
  kind: CompanyDocumentKind
  title: string
  issuedAt: string | null
  expiresAt: string | null
  sensitive: boolean
  version: number
  createdAt: string
  /** 민감 서류인데 권한이 없으면 true — 메모·파일 정보가 없다. */
  locked: boolean
  memo?: string | null
  fileName?: string
  mimeType?: string
  sizeBytes?: number
}

/** storagePath 는 어떤 응답에도 넣지 않는다. */
export function toDocumentDto(
  doc: CompanyDocument,
  version: number,
  canSeeSensitive: boolean
): DocumentDto {
  const locked = doc.sensitive && !canSeeSensitive
  return {
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    issuedAt: ymd(doc.issuedAt),
    expiresAt: ymd(doc.expiresAt),
    sensitive: doc.sensitive,
    version,
    createdAt: doc.createdAt.toISOString(),
    locked,
    ...(!locked && {
      memo: doc.memo,
      fileName: doc.fileName,
      mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes,
    }),
  }
}
