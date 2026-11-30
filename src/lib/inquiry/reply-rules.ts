/**
 * 문의 답장 승인 규칙 — 생성(proposeInquiryReply)과 실행(action execute)이 같은 함수로 계산한다.
 * registry 가 import 하는 파일이라 create/notify 를 import 하지 않는다(순환 방지).
 */
import crypto from 'node:crypto'

/** 이 길이를 넘는 초안이나 경고가 있는 초안은 웹 확인을 강제한다. */
export const REPLY_WEB_REVIEW_MAX_CHARS = 2800

export function computeRequiresWebReview(bodyText: string, missingInfo: string[]): boolean {
  return bodyText.length > REPLY_WEB_REVIEW_MAX_CHARS || missingInfo.length > 0
}

/** 승인 요약 고정 문구 — 본문·연락처를 넣지 않는다. */
export function REPLY_SUMMARY(brandName: string | null): string {
  return brandName ? `${brandName} 문의 답장` : '문의 답장'
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** OUTBOUND_DRAFT aiMeta 의 missingInfo(문자열 배열)만 안전하게 꺼낸다. */
export function missingInfoOf(aiMeta: unknown): string[] {
  const v = (aiMeta as { missingInfo?: unknown } | null)?.missingInfo
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}
