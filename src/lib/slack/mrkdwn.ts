/**
 * Slack mrkdwn 에 사용자·에이전트 입력을 넣을 때 쓰는 이스케이프.
 * `<!channel>`, `<@U…>`, `<url|text>` 같은 제어 구문이 실제 멘션·링크로 해석되지 않게 한다.
 * `&` 를 먼저 바꿔 이중 이스케이프를 막는다. 자를 때는 먼저 자르고 나중에 이스케이프한다.
 */
export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// <!channel>, <!here|here>, <!EVERYONE>, 사용자 그룹 <!subteam^S…|@team> 등 대량 멘션(라벨 변형·대소문자 포함)
// `g` 를 붙이지 않는다 — .test() 가 lastIndex 상태를 가져 버그가 난다. 치환은 stripMassMentions 가 새 정규식으로 한다.
export const MASS_MENTION_RE = /<!(channel|here|everyone|subteam\^[^>|]*)(\|[^>]*)?>/i

/** 에이전트 응답 본문에서 대량 멘션을 제거한다. */
export function stripMassMentions(text: string): string {
  return text.replace(new RegExp(MASS_MENTION_RE.source, 'gi'), '')
}

/**
 * Slack 이 본문에 붙인 `&amp;`·`&lt;`·`&gt;` 를 원래 글자로 돌린다(에이전트에게 넘기는 글 전용).
 * `&amp;` 를 마지막에 풀어야 `&amp;lt;` 가 `<` 로 두 번 풀리지 않는다.
 */
export function unescapeSlackText(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}
