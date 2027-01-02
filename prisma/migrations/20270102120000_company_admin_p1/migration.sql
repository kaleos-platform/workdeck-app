-- CreateEnum
CREATE TYPE "CompanyEntityType" AS ENUM ('SOLE', 'STOCK', 'LLC');

-- CreateEnum
CREATE TYPE "CompanyTaxType" AS ENUM ('GENERAL', 'SIMPLIFIED', 'EXEMPT');

-- CreateEnum
CREATE TYPE "Tri" AS ENUM ('YES', 'NO', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "CompanyDocumentKind" AS ENUM ('BUSINESS_REGISTRATION', 'ARTICLES', 'CORP_REGISTRY', 'SHAREHOLDER_REGISTER', 'BANK_ACCOUNT_COPY', 'CONTRACT', 'INTERNAL_RULE', 'CERTIFICATION', 'TAX_CERTIFICATE', 'SEAL_CERTIFICATE', 'MEETING_MINUTES', 'OTHER');

-- CreateEnum
CREATE TYPE "CompanyDocumentStatus" AS ENUM ('PENDING', 'ACTIVE');

-- CreateEnum
CREATE TYPE "CompanyDocumentAccessAction" AS ENUM ('VIEW', 'DOWNLOAD', 'EXPORT');

-- CreateTable
CREATE TABLE "CompanyLegalProfile" (
    "spaceId" TEXT NOT NULL,
    "entityType" "CompanyEntityType" NOT NULL,
    "taxType" "CompanyTaxType" NOT NULL,
    "fiscalYearEndMonth" INTEGER,
    "hasEmployees" "Tri" NOT NULL,
    "hasWithholdingPayments" "Tri" NOT NULL,
    "withholdingSemiAnnual" "Tri" NOT NULL,
    "sincereFilingTarget" "Tri" NOT NULL,
    "prevPeriodSupplyOver150M" "Tri",
    "eTaxInvoiceRequired" "Tri",
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyLegalProfile_pkey" PRIMARY KEY ("spaceId")
);

-- CreateTable
CREATE TABLE "CompanyDocument" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "kind" "CompanyDocumentKind" NOT NULL,
    "title" TEXT NOT NULL,
    "memo" TEXT,
    "storagePath" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "issuedAt" DATE,
    "expiresAt" DATE,
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "status" "CompanyDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "supersedesId" TEXT,
    "uploadedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyDocumentAccessLog" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "documentId" TEXT,
    "exportId" TEXT,
    "action" "CompanyDocumentAccessAction" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyDocumentAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyFileDeletion" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "paths" JSONB NOT NULL,
    "bytes" INTEGER NOT NULL,
    "claimableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "sweepPrefix" BOOLEAN NOT NULL DEFAULT false,
    "sweepCutoffAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyFileDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyDocument_storagePath_key" ON "CompanyDocument"("storagePath");

-- CreateIndex
CREATE INDEX "CompanyDocument_spaceId_status_kind_idx" ON "CompanyDocument"("spaceId", "status", "kind");

-- CreateIndex
CREATE INDEX "CompanyDocument_spaceId_expiresAt_idx" ON "CompanyDocument"("spaceId", "expiresAt");

-- CreateIndex
CREATE INDEX "CompanyDocument_supersedesId_idx" ON "CompanyDocument"("supersedesId");

-- CreateIndex
CREATE INDEX "CompanyDocumentAccessLog_spaceId_createdAt_idx" ON "CompanyDocumentAccessLog"("spaceId", "createdAt");

-- CreateIndex
CREATE INDEX "CompanyDocumentAccessLog_createdAt_idx" ON "CompanyDocumentAccessLog"("createdAt");

-- CreateIndex
CREATE INDEX "CompanyFileDeletion_spaceId_idx" ON "CompanyFileDeletion"("spaceId");

-- CreateIndex
CREATE INDEX "CompanyFileDeletion_claimableAt_idx" ON "CompanyFileDeletion"("claimableAt");

-- AddForeignKey
ALTER TABLE "CompanyLegalProfile" ADD CONSTRAINT "CompanyLegalProfile_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyDocument" ADD CONSTRAINT "CompanyDocument_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyDocument" ADD CONSTRAINT "CompanyDocument_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "CompanyDocument"("id") ON DELETE NO ACTION ON UPDATE CASCADE;


ALTER TABLE "CompanyLegalProfile" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CompanyDocument" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CompanyDocumentAccessLog" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "CompanyFileDeletion" ENABLE ROW LEVEL SECURITY;
