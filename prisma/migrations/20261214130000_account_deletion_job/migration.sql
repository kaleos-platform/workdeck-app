-- CreateEnum
CREATE TYPE "AccountDeletionStage" AS ENUM ('APPROVED', 'DB_DONE', 'FILES_DONE', 'DONE', 'BLOCKED');

-- CreateTable
CREATE TABLE "AccountDeletionJob" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "soloSpaceIds" TEXT[],
    "stage" "AccountDeletionStage" NOT NULL DEFAULT 'APPROVED',
    "blockReason" TEXT,
    "blockDetail" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "actorUserId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountDeletionJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccountDeletionJob_stage_leaseUntil_idx" ON "AccountDeletionJob"("stage", "leaseUntil");

-- CreateIndex
CREATE INDEX "AccountDeletionJob_userId_idx" ON "AccountDeletionJob"("userId");


-- 앱 서버(Prisma)만 접근 — Supabase 공개 API 차단
ALTER TABLE "AccountDeletionJob" ENABLE ROW LEVEL SECURITY;
