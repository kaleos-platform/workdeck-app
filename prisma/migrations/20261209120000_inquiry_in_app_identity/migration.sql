-- AlterTable
ALTER TABLE "InquiryForm" ADD COLUMN     "identityRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "identitySecretEnc" TEXT,
ADD COLUMN     "identitySecretIv" TEXT;

-- AlterTable
ALTER TABLE "InquiryConversation" ADD COLUMN     "customerContextEnc" TEXT,
ADD COLUMN     "customerContextIv" TEXT,
ADD COLUMN     "customerKeyHash" TEXT,
ADD COLUMN     "identityVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "requesterSpaceId" TEXT;

-- CreateIndex
CREATE INDEX "InquiryConversation_spaceId_customerKeyHash_createdAt_idx" ON "InquiryConversation"("spaceId", "customerKeyHash", "createdAt");

-- CreateIndex
CREATE INDEX "InquiryConversation_requesterSpaceId_source_createdAt_idx" ON "InquiryConversation"("requesterSpaceId", "source", "createdAt");

