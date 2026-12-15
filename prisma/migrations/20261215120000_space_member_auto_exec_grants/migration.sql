-- AlterTable
ALTER TABLE "SpaceMember" ADD COLUMN     "autoExecGrants" JSONB NOT NULL DEFAULT '{}';

-- CreateIndex
CREATE INDEX "AgentPendingAction_spaceId_decidedBy_decidedAt_idx" ON "AgentPendingAction"("spaceId", "decidedBy", "decidedAt");
