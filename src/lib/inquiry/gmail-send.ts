/**
 * 문의 답장 발송 — 단계 2 스텁.
 * 단계 3에서 이 파일의 sendInquiryReply 를 Gmail 발송으로 교체하고 오류 분류(PreRequest 여부)만 채운다.
 * 로그·오류 메시지에 본문·이메일·전화 원문을 넣지 않는다.
 */

/** 요청을 보내기 전에 확정된 실패(미연결·명확한 4xx 등) — 발송 게이트를 안전하게 되돌릴 수 있다. */
export class InquirySendPreRequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InquirySendPreRequestError'
  }
}

export interface InquirySendInput {
  spaceId: string
  conversationId: string
  messageId: string
  actionId: string
}

export async function sendInquiryReply(
  _input: InquirySendInput
): Promise<{ sentMessageId: string }> {
  // 단계 3에서 Gmail 발송으로 교체한다. 그 전까지는 항상 요청 전 실패.
  throw new InquirySendPreRequestError('발송 채널 미연결')
}
