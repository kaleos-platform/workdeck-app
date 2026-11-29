/**
 * Blind index(HMAC-SHA256) 공용 유틸 — 암호화 컬럼의 동등검색·중복판정용 해시.
 * 덱마다 키(env)를 분리해 키 교체·유출 범위가 엮이지 않게 한다(AES 키와도 분리).
 * 키는 호출 시점에 env 에서 읽는다(테스트에서 env 를 바꿔 끼울 수 있게).
 */
import crypto from 'node:crypto'

function getHmacKey(envName: string): Buffer {
  const hexKey = process.env[envName]
  if (!hexKey) {
    throw new Error(`${envName} 환경변수가 설정되지 않았습니다`)
  }
  const buf = Buffer.from(hexKey, 'hex')
  if (buf.length < 32) {
    throw new Error(`${envName} 는 최소 32바이트(64자 hex)여야 합니다`)
  }
  return buf
}

/** 정규화된 값의 HMAC-SHA256 해시(hex). envName = 키를 담은 환경변수 이름 */
export function hmacBlindIndex(envName: string, normalized: string): string {
  return crypto.createHmac('sha256', getHmacKey(envName)).update(normalized, 'utf8').digest('hex')
}
