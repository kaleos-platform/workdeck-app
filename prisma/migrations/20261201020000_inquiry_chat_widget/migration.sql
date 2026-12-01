-- AlterTable
ALTER TABLE "InquiryBrandSetting" ADD COLUMN     "publicFaqMd" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "InquiryFollowupLog" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'FOLLOWUP';

-- CreateTable
CREATE TABLE "InquiryChatDailyStat" (
    "id" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "faqAnswered" INTEGER NOT NULL DEFAULT 0,
    "resolved" INTEGER NOT NULL DEFAULT 0,
    "intakeStarted" INTEGER NOT NULL DEFAULT 0,
    "submitted" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "InquiryChatDailyStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InquiryChatDailyStat_formId_day_key" ON "InquiryChatDailyStat"("formId", "day");

-- CreateIndex
CREATE INDEX "InquiryFollowupLog_formId_kind_createdAt_idx" ON "InquiryFollowupLog"("formId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryFollowupLog_spaceId_kind_createdAt_idx" ON "InquiryFollowupLog"("spaceId", "kind", "createdAt");

-- AddForeignKey
ALTER TABLE "InquiryChatDailyStat" ADD CONSTRAINT "InquiryChatDailyStat_formId_fkey" FOREIGN KEY ("formId") REFERENCES "InquiryForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryChatDailyStat" ADD CONSTRAINT "InquiryChatDailyStat_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 서버(Prisma)만 접근한다 — Data API 차단
ALTER TABLE "InquiryChatDailyStat" ENABLE ROW LEVEL SECURITY;
