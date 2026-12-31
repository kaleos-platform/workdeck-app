-- AlterTable
ALTER TABLE "InquiryConversation" ADD COLUMN     "knowledgeGapItemId" TEXT;

-- CreateIndex
CREATE INDEX "InquiryConversation_knowledgeGapItemId_idx" ON "InquiryConversation"("knowledgeGapItemId");

-- AddForeignKey
ALTER TABLE "InquiryConversation" ADD CONSTRAINT "InquiryConversation_knowledgeGapItemId_fkey" FOREIGN KEY ("knowledgeGapItemId") REFERENCES "InquiryKnowledgeItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

