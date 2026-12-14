-- NOTICES 권한을 OPERATORS(운영자 권한 관리) 보유자에게 부여.
-- enum 값 추가와 같은 트랜잭션에서는 새 값을 쓸 수 없어 별도 마이그레이션으로 분리했다.
UPDATE "User"
SET "adminPermissions" = array_append("adminPermissions", 'NOTICES'::"AdminPermission")
WHERE 'OPERATORS'::"AdminPermission" = ANY("adminPermissions")
  AND NOT ('NOTICES'::"AdminPermission" = ANY("adminPermissions"));
