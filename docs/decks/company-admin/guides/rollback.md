# 회사 관리 롤백 체크리스트

계획: `docs/plans/2027-01-02-company-admin-p1.md` §8.

**코드 버그만 고칠 때**(데이터 유지)는 이 절차를 쓰지 않는다. 해당 커밋을 revert하거나 고쳐서 다시 배포한다.

기능 전체를 걷어 낼 때는 순서를 지킨다. 모든 단계는 다시 실행해도 안전하고, 실패하면 같은 단계부터 다시 한다.

## 진행 기록

| 단계                  | 할 일                                                                                                                                                                | 완료 확인                         | 실패하면                                                     | 시각 | 결과 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------ | ---- | ---- |
| R1 쓰기 중지          | env `COMPANY_ADMIN_WRITES_DISABLED=1` 설정 후 재배포. 읽기·내보내기는 그대로                                                                                         | 쓰기 API 503, 새 PENDING 0        | env 재확인 후 반복                                           |      |      |
| R2 내보내기 안내      | 서류가 있는 Space의 OWNER·ADMIN에게 내보내기 링크(`/settings/billing?space=<spaceId>&export=company-admin`) 메일을 보내고 7일 기다린다. 도그푸딩 Space는 직접 받는다 | 대상 Space 목록과 발송 기록       | 실패 수신자만 재발송                                         |      |      |
| R3 파일 비우기        | 아래 스크립트                                                                                                                                                        | 원장 0건, 버킷 객체 0개           | cron을 한 번 더 돌리고 같은 스크립트를 다시 실행             |      |      |
| R4 cron·스키마 내리기 | R3 확인 뒤에만. 아래 순서                                                                                                                                            | 마이그레이션 적용, 열람 기록 잔존 | 마이그레이션 실패 시 코드 revert를 되돌려 R3 상태로 돌아간다 |      |      |

## R3

명령 앞의 `NODE_PATH`·`--conditions=react-server`는 tsx에서 `server-only` import를 풀기 위한 것이다. 빼면 실행되지 않는다.

```bash
NODE_PATH=node_modules/next/dist/compiled NODE_OPTIONS=--conditions=react-server npx tsx scripts/company-admin/rollback-drain.ts           # dry-run: documents / ledgerRows / bucketObjects
NODE_PATH=node_modules/next/dist/compiled NODE_OPTIONS=--conditions=react-server npx tsx scripts/company-admin/rollback-drain.ts --apply   # 서류 경로를 원장으로 옮기고 행 삭제
# 정리 cron(company-admin-file-cleanup, 30분)이 원장을 비운 뒤
NODE_PATH=node_modules/next/dist/compiled NODE_OPTIONS=--conditions=react-server npx tsx scripts/company-admin/rollback-drain.ts --apply   # 버킷에 남은 객체 삭제, 결과 확인
```

- 확정 전 업로드의 원장 행은 업로드 URL이 만료된 뒤(마지막 발급 후 2시간 20분)에 처리된다.
- 2차 sweep 예약 행도 처리될 때까지 원장에 남는다.
- 운영에서 실행하려면 에디 승인이 필요하다.

## R4

1. 정리 cron은 **열람 기록 2년 삭제를 남겨야 하므로** 지우지 않는다. 파일 처리 부분만 걷어 내고 `deleteExpiredAccessLogs`는 남긴다.
2. 코드를 revert한다. `PURGERS['company-admin']`, `delete-user.ts`의 `company-files` 정리, 구독 화면의 내보내기 진입점이 함께 빠져야 한다.
3. 새 마이그레이션(`migrate dev`로 생성, `migrate deploy`로 적용)으로 `CompanyDocument`, `CompanyLegalProfile`, `CompanyFileDeletion`을 지운다. **`CompanyDocumentAccessLog`는 남긴다**(보관 의무).
4. 코드 배포를 확인한 **뒤에** 빈 버킷 `company-files`를 지운다. 먼저 지우면 계정 삭제의 파일 정리가 막힐 수 있다.

`migrate reset`과 운영 DB 직접 SQL은 쓰지 않는다.
