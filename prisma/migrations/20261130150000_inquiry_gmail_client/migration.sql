-- AlterTable
ALTER TABLE "InquirySettings" ADD COLUMN     "gmailClientId" TEXT,
ADD COLUMN     "gmailClientSecretEnc" TEXT,
ADD COLUMN     "gmailClientSecretIv" TEXT;

-- AlterTable
ALTER TABLE "InquiryMailbox" ADD COLUMN     "issuedClientId" TEXT;
