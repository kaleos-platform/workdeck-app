-- 문의 관리(inquiry) DeckApp + 과금 상품 등록 (데이터 전용 마이그레이션)
-- 운영 배포(`prisma migrate deploy`)는 seed.ts 를 실행하지 않으므로 여기서 등록한다.
-- 과금 상품은 준비중(released=false)·FREE_BETA 로 시작하고, 이미 있으면 운영 값을 건드리지 않는다.

INSERT INTO "DeckApp" ("id", "name", "description", "isActive")
VALUES ('inquiry', '문의 관리', '웹 문의 폼 접수·문의함·답장', true)
ON CONFLICT ("id") DO UPDATE
  SET "name" = EXCLUDED."name",
      "description" = EXCLUDED."description";

INSERT INTO "BillingDeckProduct" ("id", "name", "pricingMode", "monthlyPrice", "isActive", "released", "createdAt", "updatedAt")
VALUES ('inquiry', '문의 관리', 'FREE_BETA', 20000, true, false, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;
