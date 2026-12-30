-- AlterTable
ALTER TABLE "InquiryConversation" ADD COLUMN     "attachGrantExpiresAt" TIMESTAMP(3),
ADD COLUMN     "attachGrantHash" TEXT,
ADD COLUMN     "closedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "InquiryAttachment" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InquiryAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InquiryFileDeletion" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "paths" JSONB NOT NULL,
    "bytes" INTEGER NOT NULL,
    "claimableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InquiryFileDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InquiryAttachment_path_key" ON "InquiryAttachment"("path");

-- CreateIndex
CREATE INDEX "InquiryAttachment_spaceId_idx" ON "InquiryAttachment"("spaceId");

-- CreateIndex
CREATE INDEX "InquiryAttachment_conversationId_idx" ON "InquiryAttachment"("conversationId");

-- CreateIndex
CREATE INDEX "InquiryFileDeletion_spaceId_idx" ON "InquiryFileDeletion"("spaceId");

-- CreateIndex
CREATE INDEX "InquiryFileDeletion_claimableAt_idx" ON "InquiryFileDeletion"("claimableAt");

-- CreateIndex
CREATE UNIQUE INDEX "InquiryConversation_attachGrantHash_key" ON "InquiryConversation"("attachGrantHash");

-- AddForeignKey
ALTER TABLE "InquiryAttachment" ADD CONSTRAINT "InquiryAttachment_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryAttachment" ADD CONSTRAINT "InquiryAttachment_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "InquiryConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "InquiryAttachment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InquiryFileDeletion" ENABLE ROW LEVEL SECURITY;
