export const DEFAULT_MODEL = 'claude-opus-4-8'

/** 에이전트별 모델 → env → 기본값. agent-loop 와 크레딧 원장(가격 확인)이 같은 값을 쓴다. */
export function resolveModel(agentModel?: string | null): string {
  return agentModel?.trim() || process.env.WORKDECK_AGENT_MODEL?.trim() || DEFAULT_MODEL
}
