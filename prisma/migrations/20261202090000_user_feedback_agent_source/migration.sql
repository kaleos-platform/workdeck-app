-- DropForeignKey
ALTER TABLE "UserFeedback" DROP CONSTRAINT "UserFeedback_userId_fkey";

-- AlterTable
ALTER TABLE "UserFeedback" ADD COLUMN     "agentId" TEXT,
ADD COLUMN     "agentLabel" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "UserFeedback_spaceId_agentLabel_createdAt_idx" ON "UserFeedback"("spaceId", "agentLabel", "createdAt");

-- AddForeignKey
ALTER TABLE "UserFeedback" ADD CONSTRAINT "UserFeedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFeedback" ADD CONSTRAINT "UserFeedback_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 접수 출처 배타 CHECK: 사용자 접수(userId 있음, 에이전트 칸 비움) 또는 에이전트 접수(userId 없음, 비어 있지 않은 label 필수).
-- agentId 는 SpaceAgent 삭제로 SetNull 이 돼도 label 이 남아 통과한다.
ALTER TABLE "UserFeedback" ADD CONSTRAINT "UserFeedback_source_check" CHECK (
  ("userId" IS NOT NULL AND "agentId" IS NULL AND "agentLabel" IS NULL)
  OR ("userId" IS NULL AND "agentLabel" IS NOT NULL AND length(btrim("agentLabel")) > 0)
);
