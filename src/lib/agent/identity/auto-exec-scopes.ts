/** 바로 실행(신뢰 계정) 화면에 보일 업무 쓰기 scope 와 한국어 이름. 클라이언트에서도 import 하므로 서버 의존을 두지 않는다. */
export const AUTO_EXEC_SCOPES = [
  { scope: 'sellerhub:write', label: '브랜드 운영' },
  { scope: 'finance:write', label: '재무 관리' },
  { scope: 'ads:write', label: '쿠팡 광고' },
  { scope: 'meta:write', label: '메타 광고' },
  { scope: 'google:write', label: '구글 마케팅' },
  { scope: 'sc:write', label: '세일즈 콘텐츠' },
  { scope: 'hiring:write', label: '모집 관리' },
  { scope: 'inquiry:write', label: '문의 관리' },
] as const

/** 신뢰 계정 grant 가 이 scope 에 있는지(SpaceMember.autoExecGrants). */
export function hasAutoExecGrant(grants: unknown, scope: string): boolean {
  return (
    typeof grants === 'object' &&
    grants !== null &&
    Object.prototype.hasOwnProperty.call(grants, scope) &&
    Boolean((grants as Record<string, unknown>)[scope])
  )
}
