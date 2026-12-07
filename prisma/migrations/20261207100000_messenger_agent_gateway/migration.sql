-- 메신저 에이전트 게이트웨이 1단계: AgentTurn·AgentTurnCredential·SlackEventInbox + SpaceAgent 필드. 추가형(DROP·NOT NULL 추가 없음).
-- hand-write: shadow DB P3006 (prisma migrate diff 출력 + RLS)

-- AlterTable
ALTER TABLE "SpaceAgentIdentity" ADD COLUMN     "allowedUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "callWord" TEXT,
ADD COLUMN     "executor" TEXT NOT NULL DEFAULT 'workdeck',
ADD COLUMN     "iconUrl" TEXT,
ADD COLUMN     "model" TEXT,
ADD COLUMN     "persona" TEXT,
ADD COLUMN     "restrictMembers" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "SpaceSlackChannel" ADD COLUMN     "defaultAgentId" TEXT;

-- AlterTable
ALTER TABLE "WorkerToken" ADD COLUMN     "agentId" TEXT;

-- CreateTable
CREATE TABLE "AgentTurn" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "executor" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "messageTs" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "requesterSlackUserId" TEXT NOT NULL,
    "workId" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "untrustedContext" BOOLEAN NOT NULL,
    "resultText" TEXT,
    "error" TEXT,
    "deadlineAt" TIMESTAMP(3) NOT NULL,
    "claimedBy" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replyStatus" TEXT NOT NULL DEFAULT 'NONE',
    "replyText" TEXT,
    "replyTs" TEXT,
    "replyAttempts" INTEGER NOT NULL DEFAULT 0,
    "replyLeaseUntil" TIMESTAMP(3),

    CONSTRAINT "AgentTurn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentTurnCredential" (
    "id" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTurnCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SlackEventInbox" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "event" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "SlackEventInbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentTurn_workId_key" ON "AgentTurn"("workId");

-- CreateIndex
CREATE INDEX "AgentTurn_spaceId_channelId_threadTs_status_idx" ON "AgentTurn"("spaceId", "channelId", "threadTs", "status");

-- CreateIndex
CREATE INDEX "AgentTurn_agentId_status_createdAt_idx" ON "AgentTurn"("agentId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "AgentTurn_status_deadlineAt_idx" ON "AgentTurn"("status", "deadlineAt");

-- CreateIndex
CREATE INDEX "AgentTurn_replyStatus_replyLeaseUntil_idx" ON "AgentTurn"("replyStatus", "replyLeaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "AgentTurn_spaceId_channelId_messageTs_key" ON "AgentTurn"("spaceId", "channelId", "messageTs");

-- CreateIndex
CREATE UNIQUE INDEX "AgentTurnCredential_turnId_key" ON "AgentTurnCredential"("turnId");

-- CreateIndex
CREATE UNIQUE INDEX "SlackEventInbox_eventId_key" ON "SlackEventInbox"("eventId");

-- CreateIndex
CREATE INDEX "SlackEventInbox_status_createdAt_idx" ON "SlackEventInbox"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AgentPendingAction_actorTokenId_idx" ON "AgentPendingAction"("actorTokenId");

-- CreateIndex
CREATE UNIQUE INDEX "SpaceAgentIdentity_spaceId_callWord_key" ON "SpaceAgentIdentity"("spaceId", "callWord");

-- CreateIndex
CREATE INDEX "WorkerToken_agentId_idx" ON "WorkerToken"("agentId");

-- AddForeignKey
ALTER TABLE "SpaceSlackChannel" ADD CONSTRAINT "SpaceSlackChannel_defaultAgentId_fkey" FOREIGN KEY ("defaultAgentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkerToken" ADD CONSTRAINT "WorkerToken_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTurn" ADD CONSTRAINT "AgentTurn_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTurn" ADD CONSTRAINT "AgentTurn_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTurnCredential" ADD CONSTRAINT "AgentTurnCredential_turnId_fkey" FOREIGN KEY ("turnId") REFERENCES "AgentTurn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTurnCredential" ADD CONSTRAINT "AgentTurnCredential_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS (서비스 롤만 접근)
ALTER TABLE "AgentTurn" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AgentTurnCredential" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SlackEventInbox" ENABLE ROW LEVEL SECURITY;
