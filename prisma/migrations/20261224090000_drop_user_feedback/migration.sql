-- DropForeignKey
ALTER TABLE "UserFeedback" DROP CONSTRAINT "UserFeedback_userId_fkey";

-- DropForeignKey
ALTER TABLE "UserFeedback" DROP CONSTRAINT "UserFeedback_agentId_fkey";

-- DropForeignKey
ALTER TABLE "UserFeedback" DROP CONSTRAINT "UserFeedback_spaceId_fkey";

-- DropForeignKey
ALTER TABLE "UserFeedbackReply" DROP CONSTRAINT "UserFeedbackReply_feedbackId_fkey";

-- DropForeignKey
ALTER TABLE "UserFeedbackReply" DROP CONSTRAINT "UserFeedbackReply_senderId_fkey";

-- DropForeignKey
ALTER TABLE "UserFeedbackAttachment" DROP CONSTRAINT "UserFeedbackAttachment_feedbackId_fkey";

-- DropTable
DROP TABLE "UserFeedback";

-- DropTable
DROP TABLE "UserFeedbackReply";

-- DropTable
DROP TABLE "UserFeedbackAttachment";

-- DropTable
DROP TABLE "FeedbackFileDeletion";

-- DropEnum
DROP TYPE "UserFeedbackType";

-- DropEnum
DROP TYPE "UserFeedbackStatus";

-- DropEnum
DROP TYPE "UserFeedbackReplyStatus";

