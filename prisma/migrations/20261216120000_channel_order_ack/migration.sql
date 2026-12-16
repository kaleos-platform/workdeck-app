-- CreateTable
CREATE TABLE "ChannelOrderAck" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "orderKey" TEXT NOT NULL,
    "orderRef" TEXT NOT NULL,
    "productName" TEXT,
    "group" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "memo" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChannelOrderAck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChannelOrderAck_spaceId_createdAt_idx" ON "ChannelOrderAck"("spaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChannelOrderAck_channelId_orderKey_key" ON "ChannelOrderAck"("channelId", "orderKey");

-- AddForeignKey
ALTER TABLE "ChannelOrderAck" ADD CONSTRAINT "ChannelOrderAck_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "Channel"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: 앱은 service role(Prisma)로만 접근한다. anon/authenticated 정책 없음 = 차단.
ALTER TABLE "ChannelOrderAck" ENABLE ROW LEVEL SECURITY;
