// 데이터 파기 사전 안내 메일(PURGE_SOON) 본문. 문구: docs/superpowers/plans/2026-11-30-unsubscribed-data-purge.md §3
import { emailBlocks, renderEmail } from '@/lib/email/layout'
import { formatTrialUntil } from '@/lib/billing/trial-days'

const OWNER_NOTICE = '작업 공간 소유자에게 보내는 안내입니다.'
const CONTACT = '문의: cs@workdeck.work'
const SIGNATURE = 'Workdeck · workdeck.work'
const EXPORT_LABEL = '삭제 전에 서류 내려받기'

/** 이름·날짜는 호출부가 계산해 넘긴다. 이름은 emailBlocks 가 HTML 이스케이프한다. */
export function buildPurgeNoticeEmail(input: {
  deckName: string
  spaceName: string
  trialEndsAt: Date
  /** 「1월 3일」 — 이 날까지 보관 */
  lastKeepDate: string
  /** 「1월 4일」 — 이 날 삭제 */
  purgeDate: string
  /** 삭제되는 데이터 예시(예: 공고·지원자·첨부 파일) */
  dataExamples: string
  /** 업무별 추가 안내(예: 공개 중인 모집 공고도 내려간다) */
  extraNote?: string
  url: string
  /** 파기 전에 데이터를 내려받는 링크(회사 관리) */
  exportUrl?: string
}) {
  const {
    deckName,
    spaceName,
    trialEndsAt,
    lastKeepDate,
    purgeDate,
    dataExamples,
    extraNote,
    url,
    exportUrl,
  } = input
  const until = formatTrialUntil(trialEndsAt)
  const title = `${deckName} 데이터가 ${purgeDate}에 삭제됩니다`
  const subject = `[워크덱] ${deckName} 데이터가 ${purgeDate}에 삭제됩니다`
  const preheader = `${lastKeepDate}까지 구독하면 지금 데이터를 그대로 이어서 쓸 수 있습니다.`
  const lead = `${spaceName}의 ${deckName} 무료 체험은 ${until} 이용할 수 있었고, 아직 구독하지 않으셨어요.`
  const detail = `개인정보처리방침에 따라 ${deckName}에 입력한 데이터(${dataExamples})는 ${lastKeepDate}까지 보관한 뒤 ${purgeDate}에 삭제합니다. 삭제한 데이터는 되살릴 수 없어요.`
  const keep = `${lastKeepDate}까지 구독하면 지금 데이터를 그대로 이어서 쓸 수 있습니다.`
  const button = '구독하고 데이터 유지하기'
  const rows: Array<[string, string]> = [
    ['업무', deckName],
    ['작업 공간', spaceName],
    ['마지막 보관일', lastKeepDate],
    ['삭제일', purgeDate],
  ]
  const footer = [OWNER_NOTICE, CONTACT, SIGNATURE]
  const text = [
    title,
    '',
    lead,
    detail,
    keep,
    ...(extraNote ? [extraNote] : []),
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    '',
    `${button}: ${url}`,
    ...(exportUrl ? [`${EXPORT_LABEL}: ${exportUrl}`] : []),
    '',
    ...footer,
  ].join('\n')
  const html = renderEmail({
    preheader,
    header: { kind: 'workdeck', label: '데이터 삭제 안내' },
    body: [
      emailBlocks.heading(title),
      emailBlocks.paragraph(lead),
      emailBlocks.paragraph(detail),
      emailBlocks.paragraph(keep),
      ...(extraNote ? [emailBlocks.paragraph(extraNote, { muted: true })] : []),
      emailBlocks.details(rows),
      emailBlocks.button(button, url),
      emailBlocks.fallbackLink(url),
      ...(exportUrl
        ? [emailBlocks.button(EXPORT_LABEL, exportUrl), emailBlocks.fallbackLink(exportUrl)]
        : []),
    ],
    footer,
  })
  return { subject, html, text }
}
