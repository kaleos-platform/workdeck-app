-- CreateEnum
CREATE TYPE "DelOrderType" AS ENUM ('NORMAL', 'EXCHANGE');

-- AlterTable
ALTER TABLE "DelOrder" ADD COLUMN     "orderType" "DelOrderType" NOT NULL DEFAULT 'NORMAL',
ADD COLUMN     "originalOrderNumber" TEXT,
ADD COLUMN     "returnLocationId" TEXT,
ADD COLUMN     "returnOptionId" TEXT;

-- AddForeignKey
ALTER TABLE "DelOrder" ADD CONSTRAINT "DelOrder_returnLocationId_fkey" FOREIGN KEY ("returnLocationId") REFERENCES "InvStorageLocation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DelOrder" ADD CONSTRAINT "DelOrder_returnOptionId_fkey" FOREIGN KEY ("returnOptionId") REFERENCES "InvProductOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

