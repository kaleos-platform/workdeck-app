/** 서류 파일 제한 — 클라이언트에서도 import 하므로 서버 의존을 두지 않는다. */
export const COMPANY_FILES_BUCKET = 'company-files'
export const COMPANY_FILE_MAX_BYTES = 20 * 1024 * 1024
export const COMPANY_ALLOWED_MIME = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
] as const
export const COMPANY_MIME_EXT: Record<(typeof COMPANY_ALLOWED_MIME)[number], string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
}
/** 업로드 URL 유효기간 — SDK 고정 2시간(createSignedUploadUrl 에 만료 지정 인자가 없다). */
export const UPLOAD_URL_TTL_SEC = 7200
export const PENDING_CLEANUP_AFTER_SEC = UPLOAD_URL_TTL_SEC + 20 * 60
export const SIGNED_URL_TTL_SEC = 60
