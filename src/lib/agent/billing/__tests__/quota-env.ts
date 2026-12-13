// 다른 import 보다 먼저 불러, credit.ts 가 모듈 로드 때 읽는 포함량 env 를 덮어쓴다.
process.env.SALES_CONTENT_IMAGE_MONTHLY_QUOTA = '7'
process.env.AI_TEXT_MONTHLY_QUOTA = '9'
