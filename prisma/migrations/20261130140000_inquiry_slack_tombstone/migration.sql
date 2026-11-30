-- CreateTable
CREATE TABLE "InquirySlackTombstone" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "ts" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InquirySlackTombstone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InquirySlackTombstone_spaceId_createdAt_idx" ON "InquirySlackTombstone"("spaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InquirySlackTombstone_channelId_ts_key" ON "InquirySlackTombstone"("channelId", "ts");

-- AddForeignKey
ALTER TABLE "InquirySlackTombstone" ADD CONSTRAINT "InquirySlackTombstone_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

