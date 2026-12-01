-- InquiryChatDailyStat 는 서버(Prisma)만 접근한다 — Data API 차단
ALTER TABLE "InquiryChatDailyStat" ENABLE ROW LEVEL SECURITY;
