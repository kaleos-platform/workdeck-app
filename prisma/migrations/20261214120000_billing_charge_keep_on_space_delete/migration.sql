-- DropForeignKey
ALTER TABLE "BillingCharge" DROP CONSTRAINT "BillingCharge_spaceId_fkey";

-- AlterTable
ALTER TABLE "BillingCharge" ADD COLUMN     "cardSummary" TEXT,
ADD COLUMN     "detachedAt" TIMESTAMP(3),
ADD COLUMN     "ownerEmailAtDetach" TEXT,
ADD COLUMN     "payerEmail" TEXT,
ADD COLUMN     "spaceNameSnapshot" TEXT,
ALTER COLUMN "spaceId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "BillingCharge" ADD CONSTRAINT "BillingCharge_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE SET NULL ON UPDATE CASCADE;

