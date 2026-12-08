# Hermes 중계 네트워크 측정 (Task 0, 2026-12-08)

계획 `docs/superpowers/plans/2026-12-07-messenger-agent-gateway-phase1.md` Task 0 의 측정 결과다. 에디 승인(2026-12-08) 후 실행했다. 에밀리 컨테이너(`aml-hermes-emily-hermes-1`)의 설정·네트워크는 바꾸지 않았고, 측정용 컨테이너·네트워크는 모두 지웠다.

## 환경

- 맥미니 Docker 런타임: **OrbStack**(Docker Engine 29.4.0). 계획은 Docker Desktop 을 가정했다.
- 에밀리 컨테이너: 네트워크 `aml-hermes_default`, IP 192.168.107.2. `host.docker.internal` = `0.250.250.254`.

## 측정 결과

| 단계 | 측정                                                                                                                                               | 결과            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| 1    | 호스트 `127.0.0.1:18765` 임시 서버 → 에밀리 컨테이너에서 `host.docker.internal:18765`                                                              | 도달함          |
| 2    | 같은 포트에 LAN 주소(192.168.219.109)로                                                                                                            | 실패(차단)      |
| 2    | 기본 `bridge` 의 다른 컨테이너 → `host.docker.internal:18765`                                                                                      | **도달함**      |
| 2    | `aml-hermes_default` 의 다른 컨테이너 → `host.docker.internal:18765`                                                                               | **도달함**      |
| 3    | `--internal` 네트워크 `wd-relay-net` + egress 네트워크에 이중 소속한 relay(internal 주소에만 바인드) → egress 전용 컨테이너에서 internal 주소      | **도달함**      |
| 3    | 같은 relay 의 egress 주소                                                                                                                          | 실패            |
| 3    | 기본 `bridge`·`aml-hermes_default` 컨테이너, 호스트 → internal 주소                                                                                | **도달함**      |
| C    | 에밀리 컨테이너의 네트워크 네임스페이스를 공유하는 사이드카(`--network container:<에밀리>`)가 `127.0.0.1:18765` 에 바인드 → 에밀리 컨테이너 안에서 | 도달함          |
| C    | 같은 네트워크·`bridge` 컨테이너, 호스트 → 에밀리 IP:18765 / 호스트 루프백                                                                          | 모두 실패(차단) |
| C    | 사이드카의 외부 송신(https)                                                                                                                        | 성공            |

OrbStack 은 호스트 루프백을 모든 컨테이너에 열고, 네트워크 사이·호스트→컨테이너 라우팅을 허용한다. 그래서 `--internal` 도 격리가 되지 않는다.

## 분기 판정

- **분기 A(호스트 루프백 + pm2): 불가.** 다른 컨테이너가 닿는다(Step 2).
- **분기 B(internal 네트워크 사이드카): 불가.** 계획 Task 0 Step 3-5 조건("egress 네트워크의 다른 컨테이너가 internal·egress 주소 모두 실패")을 만족하지 못한다.
- **대안 C(네임스페이스 공유 사이드카): 격리 조건 충족.** 연결기 컨테이너를 `network_mode: "container:<에밀리 Hermes 컨테이너>"`(또는 compose `service:`)로 띄우고 중계를 `127.0.0.1` 에만 바인드한다. Hermes MCP 주소는 `http://127.0.0.1:<port>`. 인바운드 포트 게시 없음, 외부 송신은 에밀리 네트워크를 탄다.
  - 남는 위험: 에밀리 컨테이너 안의 모든 프로세스(Hermes 의 터미널 도구 포함)가 중계에 닿는다. 중계는 `X-Relay-Secret` 과 활성 작업이 있어야 응답하지만, 비밀은 Hermes 설정에 있으므로 Hermes 자신은 읽을 수 있다. 권한은 같은 에이전트 scope 를 넘지 않는다. untrusted 작업은 Hermes 기본 도구 없이 실행해야 한다(연결기 계약, `docs/agent/messenger-gateway.md`).
  - 운영 고려: 에밀리 컨테이너가 재시작되면 사이드카도 함께 재시작해야 한다(compose `service:` 방식이 낫다). 설정 원본은 `~/aml`(aml-infra).
  - **대안 C 채택은 에디 결정이 필요하다**(계획: "실패하지 않으면 분기 B 를 쓰지 않는다. 에디와 다른 격리 방식을 정한다"). Task 8 계획도 C 기준으로 고쳐야 한다.

## Hermes 설정 (읽기만 함)

- `mcp_servers`: `workdeck` 하나(app.workdeck.work, 일부 도구 exclude).
- `platform_toolsets`: cli·telegram·discord·whatsapp·slack·signal·homeassistant·qqbot 이 각각 `hermes-<플랫폼>` 만 적혀 있고 **MCP 이름이 없다** → 지금은 모든 플랫폼에 켜진 MCP 서버가 전부 들어간다. `cron`·`api_server` 항목은 없다.
- 크론 작업 19개 중 2개(`weekly-notion-task-cleanup-summary`=`[terminal]`, `네이버 쇼핑파트너 프로모션 3일 전 알림`=`[web]`)가 작업별 `enabled_toolsets` 를 MCP 이름 없이 갖고 있다 → 켜진 MCP 서버가 전부 합쳐진다. 1개(`daily-sync-morning`)는 빈 목록.
- 따라서 `workdeck_turn` 항목을 추가할 때는 **모든 플랫폼과 `cron` 에 `workdeck` 을 명시**하고, 위 크론 2개의 `enabled_toolsets` 에도 `workdeck` 을 넣어 `workdeck_turn` 자동 합류를 막아야 한다.
- api_server 는 꺼져 있다(설정 없음).

## 측정하지 않은 것

- api_server 활성화와 `/v1/runs` 리스트 content 의 data URL 이미지 통과 여부. api_server 를 켜는 것은 설정 변경이라 대안 C 결정 뒤, 스테이징 profile 이나 별도 Hermes 컨테이너에서 측정한다.
