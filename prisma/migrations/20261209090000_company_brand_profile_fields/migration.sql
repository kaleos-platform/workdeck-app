-- 회사 정보·브랜드 공통 칸 추가 (모두 nullable, 기존 행 영향 없음)
ALTER TABLE "HiringCompanyProfile" ADD COLUMN "logoUrl" TEXT,
ADD COLUMN "accentColor" TEXT,
ADD COLUMN "contactEmail" TEXT,
ADD COLUMN "contactPhone" TEXT,
ADD COLUMN "address" TEXT,
ADD COLUMN "businessNumber" TEXT;

ALTER TABLE "Brand" ADD COLUMN "accentColor" TEXT,
ADD COLUMN "homepageUrl" TEXT,
ADD COLUMN "contactEmail" TEXT,
ADD COLUMN "contactPhone" TEXT;
