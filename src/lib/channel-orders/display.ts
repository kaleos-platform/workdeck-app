/** 채널 주문 대조 화면 표시용 순수 함수. */

/** 채널명 끝의 영문 괄호 접미사 「(naver)」「(cafe24)」 등을 뺀 표시용 이름. 전부 지워지면 원문을 쓴다. */
export function shortChannelName(name: string): string {
  const short = name.replace(/\s*\([A-Za-z0-9_.-]+\)\s*$/, '').trim()
  return short || name
}

/** 출고 기한 경과 문구 — 1시간 미만 「출고 기한 지남」, 24시간 미만 「N시간 지남」, 이상 「N일 지남」. */
export function overdueLabel(from: string, now: string): string {
  const ms = new Date(now).getTime() - new Date(from).getTime()
  if (!(ms >= 3_600_000)) return '출고 기한 지남'
  if (ms < 86_400_000) return `출고 기한 ${Math.floor(ms / 3_600_000)}시간 지남`
  return `출고 기한 ${Math.floor(ms / 86_400_000)}일 지남`
}
