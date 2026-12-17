-- AlterTable
ALTER TABLE "SpaceAgentIdentity" ADD COLUMN "hermesLaneMode" TEXT NOT NULL DEFAULT 'all';

-- AlterTable
ALTER TABLE "WorkerToken" ADD COLUMN "turnTrust" TEXT;

-- CreateTable
CREATE TABLE "AgentExecutorLane" (
    "agentId" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "busyTurnId" TEXT,
    "uncertainAt" TIMESTAMP(3),
    "uncertainTurnId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentExecutorLane_pkey" PRIMARY KEY ("agentId","lane")
);

-- AddForeignKey
ALTER TABLE "AgentExecutorLane" ADD CONSTRAINT "AgentExecutorLane_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "SpaceAgentIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS: 앱은 service role(Prisma)로만 접근한다. anon/authenticated 정책 없음 = 차단.
ALTER TABLE "AgentExecutorLane" ENABLE ROW LEVEL SECURITY;
