
-- CreateEnum
CREATE TYPE "AdminPermission" AS ENUM ('USERS', 'SUBSCRIPTIONS', 'BILLING', 'DECKS', 'LEADS', 'FEEDBACK', 'TEMPLATES', 'OPENING_MIGRATIONS', 'INTEGRATIONS', 'RECOVERY', 'ERRORS', 'OPERATORS');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "adminPermissions" "AdminPermission"[] DEFAULT ARRAY[]::"AdminPermission"[];


-- 기존 운영자는 전체 권한으로 시작
UPDATE "User" SET "adminPermissions" = ARRAY['USERS','SUBSCRIPTIONS','BILLING','DECKS','LEADS','FEEDBACK','TEMPLATES','OPENING_MIGRATIONS','INTEGRATIONS','RECOVERY','ERRORS','OPERATORS']::"AdminPermission"[] WHERE "platformRole" = 'OPERATOR';

-- 운영자가 아니면 권한 없음 (불변식)
ALTER TABLE "User" ADD CONSTRAINT "User_adminPermissions_operator_only" CHECK ("platformRole" IS NOT NULL OR cardinality("adminPermissions") = 0);
