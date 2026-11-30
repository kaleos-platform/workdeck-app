-- CreateEnum
CREATE TYPE "TrialNoticeKind" AS ENUM ('ENDING_SOON', 'ENDED');

-- CreateTable
CREATE TABLE "TrialNoticeLog" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "deckAppId" TEXT NOT NULL,
    "kind" "TrialNoticeKind" NOT NULL,
    "trialEndsAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrialNoticeLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TrialNoticeLog_spaceId_deckAppId_kind_trialEndsAt_userId_key" ON "TrialNoticeLog"("spaceId", "deckAppId", "kind", "trialEndsAt", "userId");

-- AddForeignKey
ALTER TABLE "TrialNoticeLog" ADD CONSTRAINT "TrialNoticeLog_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Data API 잠금: 신규 테이블은 RLS 를 켠다(정책 없음 = anon/authenticated 접근 0, 서버는 Prisma 직결)
ALTER TABLE "TrialNoticeLog" ENABLE ROW LEVEL SECURITY;
