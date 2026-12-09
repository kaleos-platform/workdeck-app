-- AlterTable
ALTER TABLE "InquirySettings" ADD COLUMN     "workdeckSendSuspendedUntil" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "InquiryBrandSetting" ADD COLUMN     "replyVia" TEXT;

-- CreateTable
CREATE TABLE "InquiryReplyDelivery" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "messageId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "requestSha256" TEXT NOT NULL,
    "mailSnapshot" JSONB,
    "providerId" TEXT,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InquiryReplyDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResendWebhookEvent" (
    "id" TEXT NOT NULL,
    "svixId" TEXT NOT NULL,
    "emailId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResendWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InquiryReplyDelivery_idempotencyKey_key" ON "InquiryReplyDelivery"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "InquiryReplyDelivery_providerId_key" ON "InquiryReplyDelivery"("providerId");

-- CreateIndex
CREATE INDEX "InquiryReplyDelivery_spaceId_createdAt_idx" ON "InquiryReplyDelivery"("spaceId", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryReplyDelivery_messageId_idx" ON "InquiryReplyDelivery"("messageId");

-- CreateIndex
CREATE INDEX "InquiryReplyDelivery_status_createdAt_idx" ON "InquiryReplyDelivery"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ResendWebhookEvent_svixId_key" ON "ResendWebhookEvent"("svixId");

-- CreateIndex
CREATE INDEX "ResendWebhookEvent_emailId_idx" ON "ResendWebhookEvent"("emailId");

-- CreateIndex
CREATE INDEX "ResendWebhookEvent_createdAt_idx" ON "ResendWebhookEvent"("createdAt");

-- AddForeignKey
ALTER TABLE "InquiryReplyDelivery" ADD CONSTRAINT "InquiryReplyDelivery_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryReplyDelivery" ADD CONSTRAINT "InquiryReplyDelivery_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "InquiryMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- RLS: Supabase 공개 API 로 노출되지 않게 잠근다(서버는 Prisma 소유자 권한으로 접근)
ALTER TABLE "InquiryReplyDelivery" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ResendWebhookEvent" ENABLE ROW LEVEL SECURITY;
