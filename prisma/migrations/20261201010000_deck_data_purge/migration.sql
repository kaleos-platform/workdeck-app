-- CreateEnum
CREATE TYPE "DeckDataPurgeStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'RUNNING', 'DONE', 'SKIPPED');

-- AlterEnum
ALTER TYPE "TrialNoticeKind" ADD VALUE 'PURGE_SOON';

-- AlterTable
ALTER TABLE "HiringFileDeletion" ADD COLUMN     "bucket" TEXT NOT NULL DEFAULT 'hiring-files';

-- CreateTable
CREATE TABLE "DeckDataPurge" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "deckAppId" TEXT NOT NULL,
    "trialEndsAt" TIMESTAMP(3) NOT NULL,
    "eligibleAt" TIMESTAMP(3) NOT NULL,
    "status" "DeckDataPurgeStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "plannedCounts" JSONB NOT NULL,
    "deletedCounts" JSONB,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "skipReason" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeckDataPurge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DeckDataPurge_status_idx" ON "DeckDataPurge"("status");

-- CreateIndex
CREATE UNIQUE INDEX "DeckDataPurge_spaceId_deckAppId_trialEndsAt_key" ON "DeckDataPurge"("spaceId", "deckAppId", "trialEndsAt");


-- Data API 잠금: 신규 원장은 RLS 를 켠다(정책 없음 = anon/authenticated 접근 0, 서버는 Prisma 직결)
ALTER TABLE "DeckDataPurge" ENABLE ROW LEVEL SECURITY;
