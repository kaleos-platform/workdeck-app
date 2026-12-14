-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('WITHDRAWN', 'PURGING');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "authBanSynced" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "withdrawalReason" TEXT,
ADD COLUMN     "withdrawalStatus" "WithdrawalStatus",
ADD COLUMN     "withdrawnAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "WithdrawnCustomer" (
    "id" TEXT NOT NULL,
    "emailHash" TEXT NOT NULL,
    "trialDeckIds" TEXT[],
    "withdrawnAt" TIMESTAMP(3) NOT NULL,
    "deleteAfter" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WithdrawnCustomer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WithdrawnCustomer_emailHash_idx" ON "WithdrawnCustomer"("emailHash");

-- CreateIndex
CREATE INDEX "WithdrawnCustomer_deleteAfter_idx" ON "WithdrawnCustomer"("deleteAfter");


-- 신규 테이블 RLS 잠금 (앱은 Prisma 서버 연결로만 접근)
ALTER TABLE "WithdrawnCustomer" ENABLE ROW LEVEL SECURITY;
