-- AlterEnum
ALTER TYPE "InquiryConversationStatus" ADD VALUE 'ON_HOLD';

-- AlterTable
ALTER TABLE "InquiryConversation" ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "holdReason" TEXT,
ADD COLUMN     "internalMemo" TEXT;

-- CreateIndex
CREATE INDEX "InquiryConversation_spaceId_repliedAt_idx" ON "InquiryConversation"("spaceId", "repliedAt");

