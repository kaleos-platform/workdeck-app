-- AlterTable
ALTER TABLE "KeywordStatus" ADD COLUMN     "relevantUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NegativeKeywordTerm" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "normalized" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NegativeKeywordTerm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignBreakeven" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "breakevenRoas" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignBreakeven_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NegativeKeywordTerm_workspaceId_campaignId_idx" ON "NegativeKeywordTerm"("workspaceId", "campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "NegativeKeywordTerm_workspaceId_campaignId_normalized_key" ON "NegativeKeywordTerm"("workspaceId", "campaignId", "normalized");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignBreakeven_workspaceId_campaignId_key" ON "CampaignBreakeven"("workspaceId", "campaignId");

-- AddForeignKey
ALTER TABLE "NegativeKeywordTerm" ADD CONSTRAINT "NegativeKeywordTerm_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignBreakeven" ADD CONSTRAINT "CampaignBreakeven_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS (앱은 service role Prisma 로만 접근)
ALTER TABLE "NegativeKeywordTerm" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CampaignBreakeven" ENABLE ROW LEVEL SECURITY;
