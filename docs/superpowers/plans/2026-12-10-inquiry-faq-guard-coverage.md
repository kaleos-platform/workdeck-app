# 공개 문의 FAQ 가격 질문 가드 보강 계획

**목표:** 공개 금액 FAQ가 있는 Space에서 가격을 묻는 질문에 금액 없는 부가세 FAQ 답변도 안내한다.

**범위:** `src/lib/inquiry/chat-answer.ts`, `src/lib/inquiry/__tests__/chat-answer.test.ts`, 이 계획 파일. 운영 env·DB·`/answer`에는 접근하지 않는다.

1. 금액 원문 교체 분기를 `MONEY_RE.test(v.answer)`일 때만 실행한다. 질문의 `PRICE_WORD_RE`에 대한 공개 금액 항목 count 선차단과 기존 금액 원문 교체·서명·전체 quote 유일 항목 검사는 유지한다.
2. 프롬프트에 금액을 안내할 때 금액이 적힌 FAQ 항목의 답변만 출력하고 quotes도 그 항목에서만 고르도록 명시한다. 환불 선차단과 history PII 검사도 그대로 둔다.
3. 먼저 금액 FAQ가 존재하는 가운데 가격+부가세 질문에 별도 부가세 FAQ의 금액 없는 답변이 통과하는 실패 테스트를 작성한다. 금액 변조는 공개 원문으로 교체되고 여러 금액 항목 혼합·원문에 없는 근거는 차단되며 기존 검사가 유지되는지 확인한다.
4. 관련 테스트, `NODE_OPTIONS=--max-old-space-size=8192 npm run lint`, 동일 설정의 `npm run typecheck`를 실행한다. 계획 포함 커밋 → develop PR 및 GitHub Actions 통과 후 squash → 최신 origin/main 기반 release cherry-pick → main PR 및 CI 통과 후 squash → production `vercel inspect <url> --wait --timeout 45m` 한 번으로 Ready를 확인한다.

## 검토와 결정

- 두 차례 Codex 검토에서 지적한 공유 인용 금액 오선택과 환불 약속 위험: C와 B를 철회하고 기존 가드를 유지한다.
- history PII 예외의 국제화 이메일 우회 및 예산 소진 위험: D 전체 철회. 운영에서 재현되지 않았고 안전한 보강 비용이 커 기존 PII 동작을 유지한다.
- 답변 자체에 `가격`·`단가`가 있으면서 금액이 없으면 기존 가드가 막는 한계는 안전한 방향으로 수용한다. 공개 금액 FAQ가 없는 Space의 가격 질문도 기존처럼 선차단한다.
- 위 범위는 앞선 두 차례 리뷰 범위 안에 있어 사용자 결정에 따라 추가 리뷰 없이 진행한다.

## 롤백

문제가 발생하면 develop과 main에 해당 변경을 순서대로 revert해 질문의 가격 키워드에 의한 원문 교체 정책을 복원한다.
