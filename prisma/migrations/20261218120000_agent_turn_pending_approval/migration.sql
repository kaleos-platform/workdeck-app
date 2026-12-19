-- Hermes 명령 승인 요청 1건을 턴에 둔다(추가만, nullable).
ALTER TABLE "AgentTurn" ADD COLUMN "pendingApproval" JSONB;
