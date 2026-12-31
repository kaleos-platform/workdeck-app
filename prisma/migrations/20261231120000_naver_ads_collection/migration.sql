-- CreateEnum
CREATE TYPE "NaverAdReportType" AS ENUM ('SHOPPINGKEYWORD_DETAIL', 'SHOPPINGKEYWORD_CONVERSION_DETAIL', 'AD_CONVERSION');

-- CreateEnum
CREATE TYPE "NaverAdCollectStatus" AS ENUM ('PENDING', 'OK', 'NONE', 'FAILED');

-- CreateEnum
CREATE TYPE "NaverAdEntityType" AS ENUM ('CAMPAIGN', 'ADGROUP', 'AD');

-- CreateTable
CREATE TABLE "NaverAdSearchTermDaily" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "campaignId" TEXT NOT NULL,
    "adgroupId" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "searchTerm" TEXT NOT NULL,
    "device" TEXT NOT NULL,
    "impressions" INTEGER NOT NULL,
    "clicks" INTEGER NOT NULL,
    "cost" INTEGER NOT NULL,
    "rankSum" INTEGER NOT NULL,

    CONSTRAINT "NaverAdSearchTermDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NaverAdConversionDaily" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "reportType" "NaverAdReportType" NOT NULL,
    "date" DATE NOT NULL,
    "campaignId" TEXT NOT NULL,
    "adgroupId" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "searchTerm" TEXT NOT NULL,
    "device" TEXT NOT NULL,
    "convMethod" INTEGER NOT NULL,
    "convType" TEXT NOT NULL,
    "convCount" INTEGER NOT NULL,
    "convAmount" INTEGER NOT NULL,

    CONSTRAINT "NaverAdConversionDaily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NaverAdCollectionLog" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reportType" "NaverAdReportType" NOT NULL,
    "status" "NaverAdCollectStatus" NOT NULL,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "warning" TEXT,
    "fetchedAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "reportJobId" TEXT,

    CONSTRAINT "NaverAdCollectionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NaverAdEntity" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "type" "NaverAdEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "campaignType" TEXT,
    "status" TEXT,
    "bidAmt" INTEGER,
    "channelKey" TEXT,
    "brandKey" TEXT,
    "productRef" TEXT,
    "raw" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NaverAdEntity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NaverAdAccountState" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "entitySyncedAt" TIMESTAMP(3),
    "backfillStartedAt" TIMESTAMP(3),
    "backfillCampaignsDone" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "backfillDoneAt" TIMESTAMP(3),

    CONSTRAINT "NaverAdAccountState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NaverAdSearchTermDaily_spaceId_date_idx" ON "NaverAdSearchTermDaily"("spaceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "NaverAdSearchTermDaily_spaceId_customerId_date_campaignId_a_key" ON "NaverAdSearchTermDaily"("spaceId", "customerId", "date", "campaignId", "adgroupId", "adId", "searchTerm", "device");

-- CreateIndex
CREATE INDEX "NaverAdConversionDaily_spaceId_date_idx" ON "NaverAdConversionDaily"("spaceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "NaverAdConversionDaily_spaceId_customerId_reportType_date_c_key" ON "NaverAdConversionDaily"("spaceId", "customerId", "reportType", "date", "campaignId", "adgroupId", "adId", "searchTerm", "device", "convMethod", "convType");

-- CreateIndex
CREATE INDEX "NaverAdCollectionLog_spaceId_status_idx" ON "NaverAdCollectionLog"("spaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "NaverAdCollectionLog_spaceId_customerId_date_reportType_key" ON "NaverAdCollectionLog"("spaceId", "customerId", "date", "reportType");

-- CreateIndex
CREATE INDEX "NaverAdEntity_spaceId_customerId_type_idx" ON "NaverAdEntity"("spaceId", "customerId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "NaverAdEntity_spaceId_entityId_key" ON "NaverAdEntity"("spaceId", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "NaverAdAccountState_spaceId_customerId_key" ON "NaverAdAccountState"("spaceId", "customerId");

-- AddForeignKey
ALTER TABLE "NaverAdSearchTermDaily" ADD CONSTRAINT "NaverAdSearchTermDaily_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NaverAdConversionDaily" ADD CONSTRAINT "NaverAdConversionDaily_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NaverAdCollectionLog" ADD CONSTRAINT "NaverAdCollectionLog_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NaverAdEntity" ADD CONSTRAINT "NaverAdEntity_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NaverAdAccountState" ADD CONSTRAINT "NaverAdAccountState_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS: 서버(Prisma)만 읽고 쓴다. 정책·GRANT 없음.
ALTER TABLE "NaverAdSearchTermDaily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NaverAdConversionDaily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NaverAdCollectionLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NaverAdEntity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NaverAdAccountState" ENABLE ROW LEVEL SECURITY;
