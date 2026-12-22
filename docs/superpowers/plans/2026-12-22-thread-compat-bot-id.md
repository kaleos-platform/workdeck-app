# 스레드 호환 후속: 이름 바꿔 올린 에이전트 답글 판정 (2026-12-22)

## 문제 (prod 확인)

#2007(스레드 이어 말하기) 배포 후 prod 시험에서, 에밀리가 답한 스레드에 요청자가 이어 쓴 턴이 untrusted 로 갔다.

- 턴 cmxyr8375000307l2aidhk3l6 history: `[{u:U08DK1BPHEU, bot:false}, {u:null, bot:true, ts:1797763398.645379, author:"에밀리"}]`
- 같은 스레드 이전 trusted 턴의 replyTs = 1797763398.645379 (trustedReplyTs 에 들어 있음).
- 원인: 답글은 `reply.ts buildPostBody` 가 `username: agent.name`(chat:write.customize) 으로 올린다. 이렇게 올린 글은 Slack 이 `user` 를 비우고 `bot_id` 만 준다. 그래서 `isUntrusted` 의 `m.slackUserId === botUserId` 가 항상 거짓.
- 같은 원인의 회귀: #2006 이 `findPostedMessage` 에 `m.user === botUserId` 를 더했다. 답글 복구(`findPostedReply`, UNKNOWN/POSTING 재시도)가 이제 자기 답글을 못 찾아 not_found → 중복 게시 가능. 카드는 username 을 바꾸지 않아 `user` 가 있으므로 영향 없음.
- 12-20 확인은 karls 봇의 username 없는 글로 해서 놓쳤다.

## 변경 (Codex 1차 4건 반영)

1. `src/lib/slack/client.ts`: `getBotId(token, botUserId)` — `auth.test` 의 `bot_id` 를 botUserId 키로 프로세스 메모리에 캐시. 실패하면 null(캐시 안 함).
2. `TurnHistoryMessage.botId?: string | null` 추가, `fetchThreadHistory` 가 `m.bot_id` 를 담는다.
3. `isUntrusted(i, requester, trustedReplyTs, bot: { userId, botId: string | null })`: 봇 글 신뢰 = `trustedReplyTs.has(ts) && !edited && (slackUserId === bot.userId || (bot.botId !== null && m.botId === bot.botId))`. ts 만으로 신뢰하지 않는다(Codex #1: #2006 이전 metadata-only 복구 행의 replyTs 출처가 증명되지 않음 — 신원 확인을 유지하면 그런 행도 다른 앱 글이면 불신).
   - inbound: compat 켜짐 + history 에 봇 글이 있을 때만 `getBotId` 호출. null 이면 botId null → username 답글은 불신(fail-closed).
4. `findPostedMessage`: 메타데이터 일치 + `m.user === botUserId` → found. `user` 없고 `bot_id` 있으면 botId 와 비교. botId 캐시 미스면 `auth.test` 전에 `remainingMs(deadline) >= CALL_NEEDS_MS` 확인(Codex #3), 부족하거나 auth.test 실패면 `{kind:'deadline'}` 반환 → 호출자는 lease 를 풀고 나중에 재시도(재게시 안 함, Codex #2). 카드·답글 호출자 모두 deadline 을 release 로 처리하는 것 확인.
5. 테스트(jest, Codex #4): context(username 답글 user 없음 + 같은 bot_id → 신뢰, 다른 bot_id·botId null·수정·ts 불일치 → 불신), reply(user 없는 자기 답글 found, 다른 bot_id → not_found, auth.test 실패 → deadline, 남은 시간 부족 → auth.test 안 부름), getBotId 캐시, inbound(답글 이어쓰기 trusted).
6. 배포: develop PR → release 브랜치 cherry-pick → main PR. DB·커넥터 변경 없음.

## 검증

- `npx jest <관련 파일>`, `npx tsc --noEmit`(NODE_OPTIONS 힙 12G), eslint 변경 파일.
- prod: #monitor-workdeck 새 스레드 → 에밀리 답 → 호출어 없이 이어 쓰기 → `untrustedContext=false`, `macmini-emily-trusted` 처리.

## 롤백

- 롤백해도 이미 만들어진 trusted 턴은 그대로 둔다(신원 확인을 거친 판정이라 재검토 불필요).
- 즉시: `AGENT_THREAD_COMPAT_OFF=1` (이어 말하기 끔). 코드: main 에서 revert.

## 하지 않는 것

- botId 를 DB 컬럼으로 저장(마이그레이션) — auth.test 캐시로 충분. 토큰 교체 시에도 bot_id 는 앱 설치 단위라 같다.

## 코드 리뷰(opus) 반영

- 반영: `!!bot.botId` 로 undefined 비교 함정 차단, getBotId 는 `auth.test.user_id === botUserId` 일 때만 캐시, e2e mock 에 getBotId 추가.
- 보류: bot_id 확인 실패('deadline')의 재시도 상한 — auth.test 는 유효 토큰이면 항상 bot_id 를 주고, 토큰 무효면 그 전에 replies 가 실패해 unsearchable 로 끝나 실제 무한 대기 경로가 거의 없다. 생기면 `unverified` 결과 + 시도 상한 → NEEDS_REVIEW 로 바꾼다.
- 보류: 확인 실패 후보가 뒤쪽 user 일치 글을 가리는 문제 — 다른 앱이 같은 메타데이터를 붙인 경우에만 생긴다.
- 알려진 동작: inbound 에서 auth.test 가 한 번 실패하면 그 턴은 untrusted 로 저장되고, 그 스레드의 다음 턴도 계속 untrusted(fail-closed). 프로세스당 첫 호출에서만 생긴다.
