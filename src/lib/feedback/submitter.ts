/** 의견 접수자 표시 — agentLabel 이 있으면 에이전트 접수, 아니면 사용자(이메일 없을 수 있음). */
export function submitterOf(agentLabel: string | null, email: string | null | undefined) {
  if (agentLabel !== null) return { kind: 'agent' as const, label: agentLabel }
  return { kind: 'user' as const, label: email ?? '(이메일 없음)', email: email ?? undefined }
}
