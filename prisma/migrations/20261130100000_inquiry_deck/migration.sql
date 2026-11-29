-- CreateEnum
CREATE TYPE "InquiryConversationStatus" AS ENUM ('SPAM_SUSPECTED', 'NEEDS_REPLY', 'DRAFT_READY', 'REPLIED', 'RESOLVED_NO_REPLY');

-- CreateEnum
CREATE TYPE "InquiryTriageState" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "InquirySendState" AS ENUM ('IDLE', 'SENDING', 'SENT', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "InquiryMailboxStatus" AS ENUM ('ACTIVE', 'REAUTH_REQUIRED');

-- CreateEnum
CREATE TYPE "InquiryMessageDirection" AS ENUM ('INBOUND', 'OUTBOUND_DRAFT', 'OUTBOUND_SENT');

-- CreateEnum
CREATE TYPE "InquiryMessageChannel" AS ENUM ('WEB_FORM', 'EMAIL');

-- CreateTable
CREATE TABLE "InquiryForm" (
    "id" TEXT NOT NULL,
    "uuid" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "brandId" TEXT,
    "name" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InquiryForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquirySettings" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "categories" JSONB NOT NULL DEFAULT '[]',
    "rawRetentionMonths" INTEGER NOT NULL DEFAULT 12,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InquirySettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquiryBrandSetting" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "brandId" TEXT,
    "knowledgeMd" TEXT NOT NULL DEFAULT '',
    "requiredInfo" JSONB NOT NULL DEFAULT '[]',
    "replyTemplateMd" TEXT NOT NULL DEFAULT '',
    "signatureMd" TEXT NOT NULL DEFAULT '',
    "mailboxId" TEXT,
    "slackChannelId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InquiryBrandSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquiryFollowupLog" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "ipHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InquiryFollowupLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquiryMailbox" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "emailAddress" TEXT NOT NULL,
    "refreshTokenEnc" TEXT NOT NULL,
    "refreshTokenIv" TEXT NOT NULL,
    "connectedByUserId" TEXT NOT NULL,
    "status" "InquiryMailboxStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InquiryMailbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquiryConversation" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "brandId" TEXT,
    "source" TEXT,
    "status" "InquiryConversationStatus" NOT NULL DEFAULT 'NEEDS_REPLY',
    "resolvedNote" TEXT,
    "category" TEXT,
    "summary" TEXT,
    "contactNameEnc" TEXT,
    "contactNameIv" TEXT,
    "contactEmailEnc" TEXT,
    "contactEmailIv" TEXT,
    "contactPhoneEnc" TEXT,
    "contactPhoneIv" TEXT,
    "contactEmailHash" TEXT,
    "ipHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "spamReason" TEXT,
    "consentAt" TIMESTAMP(3) NOT NULL,
    "lastHandledAt" TIMESTAMP(3),
    "rawPurgedAt" TIMESTAMP(3),
    "insights" JSONB,
    "slackChannelId" TEXT,
    "slackMessageTs" TEXT,
    "notifyAttempts" INTEGER NOT NULL DEFAULT 0,
    "notifiedAt" TIMESTAMP(3),
    "triageState" "InquiryTriageState" NOT NULL DEFAULT 'PENDING',
    "triageAttempts" INTEGER NOT NULL DEFAULT 0,
    "replyCycle" INTEGER NOT NULL DEFAULT 0,
    "sendState" "InquirySendState" NOT NULL DEFAULT 'IDLE',
    "sendLockActionId" TEXT,
    "sendAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "repliedAt" TIMESTAMP(3),

    CONSTRAINT "InquiryConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquiryMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "direction" "InquiryMessageDirection" NOT NULL,
    "channel" "InquiryMessageChannel" NOT NULL DEFAULT 'WEB_FORM',
    "bodyText" TEXT NOT NULL,
    "bodySha256" TEXT NOT NULL,
    "aiMeta" JSONB,
    "pendingActionId" TEXT,
    "sentMessageId" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InquiryMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InquiryForm_uuid_key" ON "InquiryForm"("uuid");

-- CreateIndex
CREATE INDEX "InquiryForm_spaceId_isActive_idx" ON "InquiryForm"("spaceId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "InquirySettings_spaceId_key" ON "InquirySettings"("spaceId");

-- CreateIndex
CREATE UNIQUE INDEX "InquiryBrandSetting_spaceId_brandId_key" ON "InquiryBrandSetting"("spaceId", "brandId");

-- CreateIndex
CREATE INDEX "InquiryFollowupLog_formId_ipHash_createdAt_idx" ON "InquiryFollowupLog"("formId", "ipHash", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryFollowupLog_spaceId_createdAt_idx" ON "InquiryFollowupLog"("spaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InquiryMailbox_spaceId_emailAddress_key" ON "InquiryMailbox"("spaceId", "emailAddress");

-- CreateIndex
CREATE INDEX "InquiryConversation_formId_ipHash_createdAt_idx" ON "InquiryConversation"("formId", "ipHash", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryConversation_spaceId_status_createdAt_idx" ON "InquiryConversation"("spaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryConversation_spaceId_brandId_contactEmailHash_create_idx" ON "InquiryConversation"("spaceId", "brandId", "contactEmailHash", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryMessage_conversationId_createdAt_idx" ON "InquiryMessage"("conversationId", "createdAt");

-- AddForeignKey
ALTER TABLE "InquiryForm" ADD CONSTRAINT "InquiryForm_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryForm" ADD CONSTRAINT "InquiryForm_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquirySettings" ADD CONSTRAINT "InquirySettings_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryBrandSetting" ADD CONSTRAINT "InquiryBrandSetting_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryBrandSetting" ADD CONSTRAINT "InquiryBrandSetting_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryBrandSetting" ADD CONSTRAINT "InquiryBrandSetting_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "InquiryMailbox"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryFollowupLog" ADD CONSTRAINT "InquiryFollowupLog_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryFollowupLog" ADD CONSTRAINT "InquiryFollowupLog_formId_fkey" FOREIGN KEY ("formId") REFERENCES "InquiryForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryMailbox" ADD CONSTRAINT "InquiryMailbox_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryConversation" ADD CONSTRAINT "InquiryConversation_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryConversation" ADD CONSTRAINT "InquiryConversation_formId_fkey" FOREIGN KEY ("formId") REFERENCES "InquiryForm"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryConversation" ADD CONSTRAINT "InquiryConversation_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryMessage" ADD CONSTRAINT "InquiryMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "InquiryConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Data API 잠금: 신규 테이블은 RLS 를 켠다(정책 없음 = anon/authenticated 접근 0, 서버는 Prisma 직결)
ALTER TABLE "InquiryForm" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquirySettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquiryBrandSetting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquiryFollowupLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquiryMailbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquiryConversation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquiryMessage" ENABLE ROW LEVEL SECURITY;
