-- CreateTable
CREATE TABLE "AgentPolicyRule" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "effect" TEXT NOT NULL DEFAULT 'reject',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentPolicyRule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentPolicyRule_spaceId_enabled_idx" ON "AgentPolicyRule"("spaceId", "enabled");

-- AddForeignKey
ALTER TABLE "AgentPolicyRule" ADD CONSTRAINT "AgentPolicyRule_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: Supabase 공개 API 로 노출되지 않게 잠근다(서버는 Prisma 소유자 권한으로 접근)
ALTER TABLE "AgentPolicyRule" ENABLE ROW LEVEL SECURITY;
