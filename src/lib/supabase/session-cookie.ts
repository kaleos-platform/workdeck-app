import { combineChunks, stringFromBase64URL } from '@supabase/ssr'

// 세션 쿠키 이름: sb-<ref>-auth-token 또는 조각 .0 .1 … (code-verifier·user 쿠키는 제외)
const SESSION_COOKIE = /^(sb-.+-auth-token)(\.\d+)?$/

/**
 * JSON 객체로 읽히지 않는 세션 쿠키(조각 누락·이중 인코딩 등)의 이름을 돌려준다.
 * auth-js 는 이런 값을 문자열 그대로 받아 TypeError 를 내고, 그 메시지(= access/refresh
 * 토큰 원문)를 console.error 로 남긴다. 클라이언트에 넘기기 전에 걸러야 한다.
 */
export async function findBrokenSessionCookies(
  cookies: Array<{ name: string; value: string }>
): Promise<string[]> {
  const values = new Map(cookies.map((c) => [c.name, c.value]))
  const keys = new Set(
    cookies.flatMap((c) => {
      const key = SESSION_COOKIE.exec(c.name)?.[1]
      return key ? [key] : []
    })
  )
  const broken: string[] = []

  for (const key of keys) {
    // @supabase/ssr 가 읽는 방식 그대로 합친다.
    const combined = await combineChunks(key, (name) => values.get(name))
    if (!combined) continue
    try {
      const decoded = combined.startsWith('base64-')
        ? stringFromBase64URL(combined.slice('base64-'.length))
        : combined
      const parsed: unknown = JSON.parse(decoded)
      if (parsed && typeof parsed === 'object') continue
    } catch {
      // 해석 실패 = 손상. 값은 토큰이므로 로그에 남기지 않는다.
    }
    broken.push(...[...values.keys()].filter((name) => SESSION_COOKIE.exec(name)?.[1] === key))
  }

  return broken
}
