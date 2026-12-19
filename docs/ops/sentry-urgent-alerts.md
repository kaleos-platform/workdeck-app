# Sentry 긴급 알림 런북

## 결정 (2026-12-19, 에디)

**Sentry 알림 규칙은 만들지 않는다.** 긴급 알림은 맥미니 러너가 보낸다.

- Sentry 무료(Developer) 요금제는 Slack 연동이 비활성(「Your Slack integration has been disabled」, 유료 전환 필요)이라 Sentry 규칙으로는 Slack 알림을 받을 수 없다.
- 러너가 같은 일을 이미 한다. analyze(10분 주기)가 최근 1시간 통계로 긴급을 지정하면 Slack `#agent-dev`(C0APP3N44JZ)로 `긴급 <shortId> 1시간 N회·사용자 N명 — 분석 시작` 을 보낸다(지연 최대 10분).
- 러너가 멈추면 heartbeat(15분 주기)가 analyze 하트비트 30분 초과 시 Slack 으로 알린다(KST 하루 1회).
- 영향 사용자 수는 Sentry 사용자 정보 제거로 늘 0이라, 실제로 작동하는 긴급 기준은 「1시간 50회」와 「P1 + 24시간 안 재발」이다.

## 다시 검토할 때

맥미니와 독립된 알림이 필요해지면(러너 장기 정지가 반복되는 등) 아래 중 하나를 고른다.

1. **Sentry 이메일 알림**(무료): Monitors → New Monitor 화면 아래 「Create an issue alert」 → Alert Builder.
   - WHEN: 기본 트리거 4개(new issue created·resolved·escalates·regresses)는 지우고, 이벤트가 들어올 때마다 평가하는 트리거를 고른다.
   - IF: 이벤트 수 more than `50` in one hour.
   - THEN: 이메일(에디).
   - Environment `production`, Action interval `60 minutes`, 이름 `긴급: 1시간 50회`.
2. **Sentry Team 요금제 전환 후 Slack 재연결**: Settings → Integrations → Slack 에서 재설치 후 위 규칙의 THEN 을 Slack `#agent-dev` 로.

## 앱 내 긴급 흐름

- 러너는 10분마다 긴급 이슈를 표시(`autofix:urgent` 메모)하고 분석을 재조정한다.
- 어드민 「긴급」 칸에 긴급 이슈가 모이며, 에디가 「즉시 수정」을 누르면 10분 주기 urgent 러너가 수정안을 만든다(03:15–06:30 KST 제외). 수정안은 승인해야 PR 이 된다.
- 수동 「긴급 지정」은 최근 24시간 안에 발생한 오류에만 가능하다. 「긴급 해제」 후 24시간은 재지정하지 않고, 24시간 재발이 없으면 러너가 자동 해제한다.
