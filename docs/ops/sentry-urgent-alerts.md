# Sentry 긴급 알림 규칙 런북

운영 Sentry 에서 오류가 짧은 시간에 몰릴 때 Slack `#agent-dev`(C0APP3N44JZ)로 알리는 Issue Alert 규칙 2개를 정의한다. 규칙은 Sentry 웹 화면에서 직접 만든다(코드·API 로 만들지 않는다).

## 설정값

| 항목                   | 값                               |
| ---------------------- | -------------------------------- |
| Organization / Project | `kaleos` / `workdeck-app`        |
| Environment            | `production`                     |
| 알림 위치              | Slack `#agent-dev` (C0APP3N44JZ) |
| Action interval        | 60 minutes                       |

| 규칙 이름              | 조건                                                              |
| ---------------------- | ----------------------------------------------------------------- |
| 긴급: 1시간 사용자 3명 | Number of users affected **more than 2** in one hour (= 3명 이상) |
| 긴급: 1시간 50회       | Number of events **more than 50** in one hour                     |

Sentry 의 빈도 조건은 "more than X"(X 초과)만 지원하므로 "3명 이상"은 값 2로 입력한다. 50회는 "50회 초과" 그대로 50.

## 평가 시점

- 두 조건 모두 트리거를 **「An event or issue activity is captured」**(이벤트·이슈 활동이 잡힐 때마다 평가)로 둔다. 새 이슈가 생길 때만 평가되는 **「A new issue is created」는 쓰지 않는다**. 기존 이슈가 나중에 기준을 넘는 경우를 놓치기 때문이다.
- 공식 문서(docs.sentry.io Issue Alert 설정)는 빈도 필터가 이 두 트리거에서만 동작하고, 일치하는 이벤트·활동이 발생할 때 평가한다고 설명한다. "이벤트가 들어올 때마다 평가"라는 표현은 문서에 문자 그대로 있지는 않아, 첫 실발화 때 실제로 기존 이슈에서 울리는지 확인한다(런북 하단 검증 참고).

## 규칙 만들기 (에디, Sentry 웹)

Sentry → Alerts → Create Alert → Issues 를 연다. 규칙마다 아래를 반복한다.

1. **Select Environment**: `production`(기본 All Environments 에서 변경). 프로젝트는 `workdeck-app`.
2. **Set conditions** → When: 「An event or issue activity is captured」.
3. If(필터): 규칙 1 은 「Number of users affected」 more than `2` in one hour, 규칙 2 는 「Number of events」 more than `50` in one hour.
4. Then: Notifications 의 **Slack** → workspace 선택, channel `#agent-dev`.
5. **Action interval**: `60 minutes`. (기본값 "Get notified on every trigger"를 그대로 두지 않는다. 같은 이슈 도배 방지.)
6. Alert name 에 위 표의 이름을 입력하고 Save.

화면 항목명은 2026-12-18 기준 공식 문서에서 확인했다. Sentry UI 가 바뀌면 이름이 다를 수 있다.

## 테스트 알림

규칙 편집 화면의 If/Then 블록에서 **Send Test Notification** 을 눌러 `#agent-dev` 로 메시지가 오는지 본다. 이 테스트는 연동·채널 연결만 확인한다. 실제 조건 평가 동작은 다를 수 있으므로 첫 실발화도 기록한다.

## 오탐 기준

첫 1주 동안 하루 3회를 넘게 울리면 임계값(사용자 수·횟수)을 올리거나 규칙을 끄고 에디에게 보고한다.

## 끄기(롤백)

Alerts → Rules 에서 해당 규칙을 열어 비활성(Disable) 또는 삭제한다. 앱·러너 코드와 독립이라 다른 작업은 필요 없다.

## 앱 내 긴급 흐름과의 관계

- Sentry 알림은 사람이 보는 신호일 뿐이며 앱 동작을 직접 바꾸지 않는다.
- 러너는 10분마다 최근 1시간 통계로 긴급 이슈를 표시(`autofix:urgent` 메모)하고 분석을 재조정한다.
- 어드민 「긴급」 칸에 긴급 이슈가 모이며, 에디가 「즉시 수정」을 누르면 승인 아래 10분 주기 urgent 러너가 처리한다. 수동 「긴급 지정」·「긴급 해제」도 가능하다.

## 문서 확인 메모

Context7 은 인증이 필요해 쓰지 못했고, 위 항목명은 공식 문서(https://docs.sentry.io/product/alerts/create-alerts/issue-alert-config/)로 확인했다.
