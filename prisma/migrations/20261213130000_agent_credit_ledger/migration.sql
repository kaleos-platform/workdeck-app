-- AlterTable
ALTER TABLE "WorkspaceAiCredit" ADD COLUMN     "agentCreditQuotaMicroUsd" BIGINT,
ADD COLUMN     "agentCreditReservedMicroUsd" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "agentCreditUsedMicroUsd" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "AgentCreditEntry" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "turnId" TEXT,
    "kind" TEXT NOT NULL,
    "yearMonth" TEXT NOT NULL,
    "amountMicroUsd" BIGINT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "model" TEXT,
    "priced" BOOLEAN NOT NULL DEFAULT true,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentCreditEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentModelPrice" (
    "model" TEXT NOT NULL,
    "inputMicroUsdPerMTok" BIGINT NOT NULL,
    "outputMicroUsdPerMTok" BIGINT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentModelPrice_pkey" PRIMARY KEY ("model")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentCreditEntry_idempotencyKey_key" ON "AgentCreditEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AgentCreditEntry_jobId_idx" ON "AgentCreditEntry"("jobId");

-- CreateIndex
CREATE INDEX "AgentCreditEntry_spaceId_createdAt_idx" ON "AgentCreditEntry"("spaceId", "createdAt");

-- RLS (정책 없음 = 서비스 롤만 접근)
ALTER TABLE "AgentCreditEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentModelPrice" ENABLE ROW LEVEL SECURITY;
