-- AlterTable
ALTER TABLE "AgentTurn" ADD COLUMN     "jobId" TEXT;

-- CreateTable
CREATE TABLE "AgentJob" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'slack',
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "messageTs" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "assignedAgentId" TEXT NOT NULL,
    "canceledById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "stateVersion" INTEGER NOT NULL DEFAULT 1,
    "cardStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "cardTs" TEXT,
    "cardRenderedVersion" INTEGER NOT NULL DEFAULT 0,
    "cardApprovalCount" INTEGER NOT NULL DEFAULT 0,
    "cardLeaseId" TEXT,
    "cardLeaseUntil" TIMESTAMP(3),
    "cardAttempts" INTEGER NOT NULL DEFAULT 0,
    "cardDirtyAt" TIMESTAMP(3),
    "cardReconciledAt" TIMESTAMP(3),
    "creditYearMonth" TEXT,
    "creditReservedMicroUsd" BIGINT NOT NULL DEFAULT 0,
    "creditUsedMicroUsd" BIGINT NOT NULL DEFAULT 0,
    "creditCall" JSONB,
    "creditSettledAt" TIMESTAMP(3),

    CONSTRAINT "AgentJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentJob_cardStatus_cardLeaseUntil_idx" ON "AgentJob"("cardStatus", "cardLeaseUntil");

-- CreateIndex
CREATE INDEX "AgentJob_cardDirtyAt_idx" ON "AgentJob"("cardDirtyAt");

-- CreateIndex
CREATE INDEX "AgentJob_cardReconciledAt_idx" ON "AgentJob"("cardReconciledAt");

-- CreateIndex
CREATE INDEX "AgentJob_status_createdAt_idx" ON "AgentJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AgentJob_finishedAt_creditSettledAt_idx" ON "AgentJob"("finishedAt", "creditSettledAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentJob_spaceId_channelId_messageTs_key" ON "AgentJob"("spaceId", "channelId", "messageTs");

-- CreateIndex
CREATE INDEX "AgentTurn_jobId_idx" ON "AgentTurn"("jobId");

-- AddForeignKey
ALTER TABLE "AgentTurn" ADD CONSTRAINT "AgentTurn_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AgentJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentJob" ADD CONSTRAINT "AgentJob_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentJob" ADD CONSTRAINT "AgentJob_assignedAgentId_fkey" FOREIGN KEY ("assignedAgentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: Supabase 공개 API 로 노출되지 않게 잠근다(서버는 Prisma 소유자 권한으로 접근)
ALTER TABLE "AgentJob" ENABLE ROW LEVEL SECURITY;
