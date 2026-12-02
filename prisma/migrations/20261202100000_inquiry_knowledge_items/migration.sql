-- CreateEnum
CREATE TYPE "InquiryKnowledgeVisibility" AS ENUM ('PUBLIC', 'INTERNAL');

-- AlterTable
ALTER TABLE "InquiryConversation" ADD COLUMN     "knowledgeGapAt" TIMESTAMP(3),
ADD COLUMN     "knowledgeGapHandledAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "InquiryKnowledgeItem" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "brandId" TEXT,
    "visibility" "InquiryKnowledgeVisibility" NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "sourceConversationId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InquiryKnowledgeItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InquiryKnowledgeItem_spaceId_visibility_brandId_idx" ON "InquiryKnowledgeItem"("spaceId", "visibility", "brandId");

-- CreateIndex
CREATE INDEX "InquiryConversation_spaceId_knowledgeGapAt_idx" ON "InquiryConversation"("spaceId", "knowledgeGapAt");

-- AddForeignKey
ALTER TABLE "InquiryKnowledgeItem" ADD CONSTRAINT "InquiryKnowledgeItem_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryKnowledgeItem" ADD CONSTRAINT "InquiryKnowledgeItem_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InquiryKnowledgeItem" ADD CONSTRAINT "InquiryKnowledgeItem_sourceConversationId_fkey" FOREIGN KEY ("sourceConversationId") REFERENCES "InquiryConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- RLS (기존 inquiry 테이블과 동일: 정책 없음 = anon/authenticated 차단)
ALTER TABLE "InquiryKnowledgeItem" ENABLE ROW LEVEL SECURITY;

-- 기존 브랜드별 공개 FAQ·응대 지식을 항목으로 이전(자르지 않음)
INSERT INTO "InquiryKnowledgeItem" ("id","spaceId","brandId","visibility","question","answer","createdAt","updatedAt")
SELECT 'kmig_' || md5(random()::text || "id" || 'P'), "spaceId", "brandId", 'PUBLIC', '기존 공개 FAQ', "publicFaqMd", now(), now()
FROM "InquiryBrandSetting" WHERE length(btrim("publicFaqMd")) > 0;

INSERT INTO "InquiryKnowledgeItem" ("id","spaceId","brandId","visibility","question","answer","createdAt","updatedAt")
SELECT 'kmig_' || md5(random()::text || "id" || 'I'), "spaceId", "brandId", 'INTERNAL', '기존 응대 지식', "knowledgeMd", now(), now()
FROM "InquiryBrandSetting" WHERE length(btrim("knowledgeMd")) > 0;

-- 기존 초안의 확인 필요 → 답 못한 질문 표시(원문 파기·스팸 제외)
UPDATE "InquiryConversation" c SET "knowledgeGapAt" = c."createdAt"
WHERE c."rawPurgedAt" IS NULL AND c."status" <> 'SPAM_SUSPECTED' AND EXISTS (
SELECT 1 FROM "InquiryMessage" m WHERE m."conversationId" = c."id" AND m."direction" = 'OUTBOUND_DRAFT'
AND jsonb_typeof(m."aiMeta"->'missingInfo') = 'array' AND jsonb_array_length(m."aiMeta"->'missingInfo') > 0);
