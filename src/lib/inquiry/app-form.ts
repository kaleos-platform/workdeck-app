// 서비스 안 「의견 남기기」 폼. NEXT_PUBLIC_* 는 빌드 때 박히므로 이름을 그대로 적어야 한다.

/** 덱 셸·사이드바·launcher·에이전트 제보가 쓰는 폼 */
export const appInquiryFormId = () =>
  process.env.NEXT_PUBLIC_APP_INQUIRY_FORM_ID || process.env.NEXT_PUBLIC_INQUIRY_FORM_ID

/** 로그인 회원 바로 접수(동의 단계 생략)를 켜는 전용 폼 — 홈페이지 폼으로 폴백하지 않는다 */
export const memberInquiryFormId = () => process.env.NEXT_PUBLIC_APP_INQUIRY_FORM_ID || null
