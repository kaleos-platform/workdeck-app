-- AlterTable
ALTER TABLE "InquiryBrandSetting" ADD COLUMN     "mailFooterNote" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "mailFooterShow" JSONB;

