-- CreateEnum
CREATE TYPE "UserFeedbackReplyStatus" AS ENUM ('SENDING', 'SENT', 'FAILED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "UserFeedbackReply" (
    "id" TEXT NOT NULL,
    "feedbackId" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "senderId" TEXT,
    "toEmail" TEXT NOT NULL,
    "replyTo" TEXT NOT NULL,
    "markDone" BOOLEAN NOT NULL,
    "status" "UserFeedbackReplyStatus" NOT NULL DEFAULT 'SENDING',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "errorCode" TEXT,
    "attemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserFeedbackReply_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserFeedbackReply_clientKey_key" ON "UserFeedbackReply"("clientKey");

-- CreateIndex
CREATE INDEX "UserFeedbackReply_feedbackId_createdAt_idx" ON "UserFeedbackReply"("feedbackId", "createdAt");

-- AddForeignKey
ALTER TABLE "UserFeedbackReply" ADD CONSTRAINT "UserFeedbackReply_feedbackId_fkey" FOREIGN KEY ("feedbackId") REFERENCES "UserFeedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFeedbackReply" ADD CONSTRAINT "UserFeedbackReply_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- RLS: 앱은 service role(Prisma) 로만 접근한다(기존 user_feedback 마이그레이션과 같은 방식)
ALTER TABLE "UserFeedbackReply" ENABLE ROW LEVEL SECURITY;
