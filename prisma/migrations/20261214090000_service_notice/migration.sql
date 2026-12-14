-- CreateEnum
CREATE TYPE "ServiceNoticeLevel" AS ENUM ('INFO', 'WARNING', 'OUTAGE');

-- AlterEnum
ALTER TYPE "AdminPermission" ADD VALUE 'NOTICES';

-- CreateTable
CREATE TABLE "ServiceNotice" (
    "id" TEXT NOT NULL,
    "level" "ServiceNoticeLevel" NOT NULL,
    "message" TEXT NOT NULL,
    "linkUrl" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceNotice_active_startsAt_idx" ON "ServiceNotice"("active", "startsAt");

-- AddForeignKey
ALTER TABLE "ServiceNotice" ADD CONSTRAINT "ServiceNotice_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceNotice" ADD CONSTRAINT "ServiceNotice_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- 신규 테이블 RLS 잠금 (앱은 Prisma 서버 연결로만 접근)
ALTER TABLE "ServiceNotice" ENABLE ROW LEVEL SECURITY;
