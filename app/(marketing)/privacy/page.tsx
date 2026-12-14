import type { Metadata } from 'next'
import { COMPANY, CONTACT_EMAIL } from '@/lib/marketing/company'
import { buildMarketingMetadata } from '@/lib/marketing/seo'

export function generateMetadata(): Metadata {
  return buildMarketingMetadata({
    title: '개인정보처리방침 — Workdeck',
    description: 'Workdeck 개인정보처리방침입니다.',
    path: '/privacy',
  })
}

const sections = [
  {
    title: '1. 수집하는 개인정보 항목',
    body: `회사는 회원가입 및 서비스 제공을 위해 다음과 같은 개인정보를 수집합니다.
- 필수 항목: 이메일 주소, 인증 정보(Supabase Auth를 통한 로그인 정보)
- 이용 과정에서 생성되는 정보: 워크스페이스 내 업로드 데이터(광고 리포트, 재무 데이터, 재고 데이터 등), 서비스 이용 기록
- 결제 시: 결제 처리를 위해 필요한 정보(토스페이먼츠를 통해 처리되며, 카드번호 등 민감한 결제정보는 회사가 직접 저장하지 않습니다)
- 서비스 이용 과정에서 자동으로 수집되는 정보: 쿠키 식별자, 접속 기록·방문 페이지, 유입 경로(광고 캠페인 정보), 기기·브라우저 정보, IP 주소(대략적인 지역 추정에만 쓰이며 저장되지 않음)(서비스 이용 통계 분석 목적)
- 도입 신청 시(비회원 포함): 이름, 휴대폰 번호, 이메일 주소, 회사명, 직책, 직원 수, 유입 경로(광고 캠페인 정보·이전 페이지 주소)
- 문의하기 이용 시: 이름, 이메일, 회원 고유 ID, 문의 내용, 이용 중인 작업 공간 정보, 문의를 시작한 화면 주소, 브라우저 정보
- 기존 의견 남기기 이용 시: 회원 고유 ID, 이메일, 의견 내용, 첨부 이미지, 이용 중인 작업 공간 정보, 이용 화면 주소, 브라우저 정보`,
  },
  {
    title: '2. 개인정보의 수집 및 이용 목적',
    body: `- 회원 가입 및 관리, 본인 확인
- 서비스 제공 및 워크스페이스 운영(업로드된 데이터 분석·저장)
- 유료 서비스 이용 시 요금 결제 및 정산
- 서비스 이용 통계 분석 및 개선
- 서비스 개선 및 신규 기능 안내(선택 동의 시)
- 도입 신청 접수, 신청자 확인, 서비스 이용 안내 및 상담 연락
- 문의하기: 문의 응대 및 서비스 개선`,
  },
  {
    title: '3. 개인정보의 보유 및 이용 기간',
    body: `회사는 이용자가 회원 탈퇴를 요청하거나 수집·이용 목적이 달성된 경우 지체 없이 해당 개인정보를 파기합니다. 다만 관계 법령에 따라 보존이 필요한 경우 해당 법령이 정한 기간 동안 보관합니다.
- 도입 신청 정보: 신청자가 회원으로 가입한 경우 회원 탈퇴 시까지 보관하고, 탈퇴일로부터 1년간 보관한 뒤 파기합니다. 회원으로 가입하지 않은 경우 신청일로부터 1년간 보관한 뒤 파기합니다. 신청자가 삭제를 요청하면 지체 없이 파기합니다.
- 대금 결제 기록(주문번호, 결제 금액, 결제 일시, 카드사와 카드번호 끝 4자리, 이용 업무명, 결제 안내를 받은 이메일 주소, 작업 공간 이름, 계정 삭제 당시 작업 공간 소유자의 이메일 주소): 「전자상거래 등에서의 소비자보호에 관한 법률」에 따라 5년간 보관합니다. 회원 탈퇴나 작업 공간 삭제 뒤에도 이 기간 동안 보관한 뒤 파기합니다.
- 회원 탈퇴: 탈퇴를 신청하면 즉시 로그인이 차단되고 30일의 유예 기간이 지난 뒤 운영자 확인을 거쳐 계정과 혼자 쓰는 작업 공간의 데이터를 순차적으로 삭제합니다. 유예 기간 안에는 ${CONTACT_EMAIL}로 요청해 복구할 수 있습니다.
- 체험 중복 방지 정보: 탈퇴 후 같은 이메일로 체험을 반복하는 것을 막기 위해 이메일 주소를 복원할 수 없는 암호화값(해시)으로 바꾼 값과 체험한 업무 목록을 3년간 보관한 뒤 파기합니다.
- 체험 종료 후 구독하지 않은 업무의 데이터: 체험이 끝난 날로부터 30일간 보관한 뒤 파기합니다. 보관 기간 안에 구독하면 그대로 이어서 이용할 수 있습니다.
- 문의하기 정보: 문의 원문은 처리 후 보관 기간(기본 12개월)이 지나면 파기합니다. 이전에 접수된 의견 남기기 정보는 처리가 끝난 뒤 정리하며, 첨부 이미지는 처리 완료 후 30일, 보류 후 90일이 지나면 파기합니다.`,
  },
  {
    title: '4. 개인정보의 제3자 제공',
    body: `회사는 이용자의 동의 없이 개인정보를 제3자에게 제공하지 않습니다. 다만 법령에 특별한 규정이 있거나 수사 목적으로 법령에 정해진 절차와 방법에 따라 수사기관의 요구가 있는 경우는 예외로 합니다.`,
  },
  {
    title: '5. 개인정보 처리 위탁',
    body: `회사는 서비스 제공을 위해 다음과 같이 개인정보 처리를 위탁하고 있습니다.
- Supabase: 인증 및 데이터베이스 인프라 운영
- 토스페이먼츠: 결제 처리
- Google LLC: 서비스 이용 통계 분석(Google Analytics)
- Vercel: 서비스 호스팅, 쿠키를 사용하지 않는 방식의 이용 통계 분석(Vercel Analytics)
- Resend: 도입 신청 접수 알림 이메일 발송
- Slack: 도입 신청 접수 내부 알림(휴대폰 번호는 일부를 가려 전달)`,
  },
  {
    title: '6. 개인정보의 국외 이전',
    body: `회사는 서비스 이용 통계 분석을 위해 다음과 같이 개인정보를 국외로 이전합니다.
- 이전받는 자: Google LLC (연락처: https://support.google.com/policies)
- 이전 국가: 미국
- 이전 항목: 쿠키 식별자, 접속 기록·방문 페이지, 유입 경로(광고 캠페인 정보), 기기·브라우저 정보, IP 주소(대략적인 지역 추정에만 쓰이며 저장되지 않음)
- 이전 시기·방법: 서비스 이용 시 네트워크를 통해 전송
- 이용 목적: 서비스 이용 통계 분석 및 개선
- 보유 기간: 이벤트 단위 데이터는 수집일로부터 14개월, 집계된 통계 보고서는 Google 정책에 따름
- 거부 방법: 브라우저에서 쿠키를 차단하거나 Google 애널리틱스 차단 브라우저 부가 기능(https://tools.google.com/dlpage/gaoptout)을 설치할 수 있으며, 거부해도 서비스 이용에는 제한이 없습니다.`,
  },
  {
    title: '7. 이용자 업로드 데이터의 처리',
    body: `이용자가 서비스에 업로드하는 광고, 재무, 재고 등 업무 데이터의 소유권은 이용자에게 있습니다. 회사는 해당 데이터를 서비스 제공(분석, 대시보드 표시 등) 목적으로만 처리하며, 이용자의 요청이 있는 경우 지체 없이 삭제합니다.`,
  },
  {
    title: '8. 이용자의 권리와 행사 방법',
    body: `이용자는 언제든지 자신의 개인정보를 조회, 수정, 삭제하거나 처리 정지를 요청할 수 있으며, 서비스 내 설정 또는 아래 문의처를 통해 요청할 수 있습니다.`,
  },
  {
    title: '9. 개인정보의 안전성 확보 조치',
    body: `회사는 개인정보 보호를 위해 접근권한 관리, 데이터 암호화, 접속기록 보관 등 기술적·관리적 조치를 취하고 있습니다.`,
  },
  {
    title: '10. 개인정보보호책임자',
    body: `- 성명: ${COMPANY.privacyOfficer}\n- 전화: ${COMPANY.phone}\n- 이메일: ${COMPANY.privacyOfficerEmail}\n\n개인정보 처리와 관련한 문의, 불만 처리, 피해 구제 등에 관한 사항은 위 개인정보보호책임자에게 문의하실 수 있습니다.`,
  },
  {
    title: '부칙',
    body: `이 개인정보처리방침은 게시일로부터 시행됩니다. 방침에 관한 문의는 ${CONTACT_EMAIL}로 연락해 주시기 바랍니다.`,
  },
]

export default function PrivacyPage() {
  return (
    <div className="w-full px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
      <div className="mx-auto max-w-3xl space-y-10">
        <div className="space-y-3">
          <h1 className="text-3xl font-bold tracking-tight break-keep sm:text-4xl">
            개인정보처리방침
          </h1>
          <p className="text-sm break-keep text-muted-foreground">시행일: 2026년 12월 15일</p>
        </div>

        <div className="space-y-8">
          {sections.map((section) => (
            <div key={section.title} className="space-y-2">
              <h2 className="text-lg font-semibold break-keep">{section.title}</h2>
              <p className="leading-relaxed break-keep whitespace-pre-line text-muted-foreground">
                {section.body}
              </p>
            </div>
          ))}
        </div>

        <div className="space-y-1 rounded-lg border bg-muted/30 p-6 text-sm break-keep text-muted-foreground">
          <p className="font-semibold text-foreground">{COMPANY.name}</p>
          <p>대표자: {COMPANY.ceo}</p>
          <p>사업자등록번호: {COMPANY.registrationNumber}</p>
          <p>통신판매업신고번호: {COMPANY.mailOrderNumber}</p>
          <p>주소: {COMPANY.address}</p>
          <p>고객센터: {COMPANY.phone}</p>
        </div>
      </div>
    </div>
  )
}
