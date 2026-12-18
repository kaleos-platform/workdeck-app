import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SLACK_ALREADY_APPROVED } from '@/lib/inquiry/slack-approved'
import { toast } from 'sonner'
import { InquiryDraftPanel, type DraftConversation } from '../inquiry-draft-panel'

jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const res = (status: number, body: unknown) => ({
  status,
  ok: status < 300,
  json: async () => body,
})
const fetchMock = jest.fn()

const base: DraftConversation = {
  id: 'c1',
  status: 'DRAFT_READY',
  category: 'quote',
  summary: '견적 문의',
  resolvedNote: null,
  triageState: 'DONE',
  sendState: 'IDLE',
  sendAttemptAt: null,
  sendLockActionId: null,
  senderMailbox: { emailAddress: 'sales@meaninglab.kr', status: 'ACTIVE' },
  replyMailbox: { emailAddress: 'sales@meaninglab.kr', status: 'ACTIVE' },
  workdeckSender: null,
  brand: { id: 'b1', name: '미닝랩' },
  messages: [],
  latestDraft: {
    id: 'd1',
    bodyText: '안녕하세요. 납기는 3일입니다.',
    missingInfo: ['납기 3일'],
    priorRefsCount: 2,
    action: { status: 'PENDING', error: null },
  },
  requiresWebReview: true,
  activeCategories: [{ key: 'quote', label: '견적' }],
  spamReason: null,
  replyTemplate: { templateMd: '안녕하세요.', signatureMd: '미닝랩 드림' },
  mailPreview: {
    identity: {
      name: '미닝랩',
      logoUrl: null,
      accentColor: null,
      contactEmail: null,
      contactPhone: null,
      homepageUrl: null,
      address: null,
      businessNumber: null,
      links: [],
    },
    footerNote: '',
    show: { logo: true, contact: true, links: true },
  },
  recipientMasked: 'k***@gmail.com',
  holdReason: null,
  heldAt: null,
  rawPurgedAt: null,
  rawRetentionUntil: null,
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
})

it('경고가 있으면 발송 확인창에 경고를 다시 보여 준다', async () => {
  render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
  expect(screen.getByText('이전 문의 2건 참고')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  const dialog = await screen.findByRole('alertdialog')
  expect(dialog.textContent).toContain('확인이 필요한 내용이 있습니다')
  expect(dialog.textContent).toContain('납기 3일')
})

it('Slack 에서 이미 승인되어 409 면 안내를 보여 준다', async () => {
  const onChanged = jest.fn()
  fetchMock.mockResolvedValueOnce(res(409, { message: SLACK_ALREADY_APPROVED }))
  render(<InquiryDraftPanel c={base} onChanged={onChanged} />)
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  fireEvent.click(await screen.findByRole('button', { name: '보내기' }))
  await waitFor(() =>
    expect(screen.getAllByText('Slack에서 이미 승인됨').length).toBeGreaterThan(0)
  )
  expect(onChanged).toHaveBeenCalled()
})

it('그 밖의 409 는 일반 제목과 서버 메시지를 보여 준다(Slack 승인으로 단정하지 않음)', async () => {
  fetchMock.mockResolvedValueOnce(
    res(409, { message: '이미 발송 중이거나 결과 확인이 필요한 문의입니다' })
  )
  render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  fireEvent.click(await screen.findByRole('button', { name: '보내기' }))
  await waitFor(() => expect(screen.getByText('처리할 수 없는 상태입니다')).toBeTruthy())
  expect(screen.getByText('이미 발송 중이거나 결과 확인이 필요한 문의입니다')).toBeTruthy()
  expect(screen.queryByText('Slack에서 이미 승인됨')).toBeNull()
})

it('만료된 초안은 안내만 보이고 편집·발송은 잠기지 않는다', () => {
  const expired = {
    ...base,
    latestDraft: { ...base.latestDraft!, action: { status: 'EXPIRED', error: null } },
  }
  render(<InquiryDraftPanel c={expired} onChanged={jest.fn()} />)
  // 만료 안내는 「알림」 안으로 접힌다
  expect(screen.queryByText('초안이 만료되었습니다')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '알림 1건' }))
  expect(screen.getByText('초안이 만료되었습니다')).toBeTruthy()
  expect((screen.getByLabelText('답장 내용') as HTMLTextAreaElement).disabled).toBe(false)
  expect((screen.getByRole('button', { name: '발송' }) as HTMLButtonElement).disabled).toBe(false)
})

it('AI 초안이 없으면 템플릿 + 빈 줄 + 서명으로 시작하고 마스킹된 수신자를 보여 준다', () => {
  render(<InquiryDraftPanel c={{ ...base, latestDraft: null }} onChanged={jest.fn()} />)
  expect((screen.getByLabelText('답장 내용') as HTMLTextAreaElement).value).toBe(
    '안녕하세요.\n\n미닝랩 드림'
  )
  expect(screen.getByText('미닝랩 · sales@meaninglab.kr에서 k***@gmail.com에게 발송')).toBeTruthy()
})

it('발송 문구에 브랜드·발신 메일함·마스킹 수신자를 보여 주고, 메일함이 없으면 연결 링크를 준다', () => {
  const { unmount } = render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
  expect(screen.getByText('미닝랩 · sales@meaninglab.kr에서 k***@gmail.com에게 발송')).toBeTruthy()
  unmount()
  render(<InquiryDraftPanel c={{ ...base, replyMailbox: null }} onChanged={jest.fn()} />)
  const link = screen.getByRole('link', { name: '브랜드별 응대에서 선택' })
  expect(link.getAttribute('href')).toMatch(/\?tab=brand$/)
})

it('메일함이 다시 연결 필요 상태면 경고를 보여 준다', () => {
  render(
    <InquiryDraftPanel
      c={{ ...base, replyMailbox: { emailAddress: 'a@b.kr', status: 'REAUTH_REQUIRED' } }}
      onChanged={jest.fn()}
    />
  )
  expect(screen.getByText('발신 메일함을 다시 연결해야 합니다')).toBeTruthy()
})

it('발송 성공이면 Gmail 접수 문구와 반송 확인 안내를 보여 준다', async () => {
  fetchMock.mockResolvedValueOnce(res(200, { outcome: 'SENT' }))
  render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '발송' }))
  fireEvent.click(await screen.findByRole('button', { name: '보내기' }))
  await waitFor(() =>
    expect(toast.success).toHaveBeenCalledWith('답장을 보냈습니다(Gmail 접수)', {
      description: '반송·전달 여부는 그 Gmail 메일함에서 확인하세요',
    })
  )
})

describe('결과 불명(UNKNOWN) 복구', () => {
  const unknown = (attemptedMinutesAgo: number): DraftConversation => ({
    ...base,
    sendState: 'UNKNOWN',
    sendLockActionId: 'act1',
    sendAttemptAt: new Date(Date.now() - attemptedMinutesAgo * 60000).toISOString(),
  })

  it('30분 전에는 다시 보내기 허용이 비활성이고 남은 시간을 안내한다', () => {
    render(<InquiryDraftPanel c={unknown(10)} onChanged={jest.fn()} />)
    expect(screen.getByText(/sales@meaninglab\.kr 보낸편지함을 확인해 주세요/)).toBeTruthy()
    const release = screen.getByRole('button', { name: '안 갔음, 다시 보낼 수 있게' })
    expect((release as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/20분 뒤 가능/)).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: '보냈음으로 표시' }) as HTMLButtonElement).disabled
    ).toBe(false)
  })

  it('30분 뒤 RELEASE 는 확인창을 거쳐 화면이 본 actionId 와 함께 요청한다', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }))
    const onChanged = jest.fn()
    render(<InquiryDraftPanel c={unknown(31)} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: '안 갔음, 다시 보낼 수 있게' }))
    fireEvent.click(await screen.findByRole('button', { name: '확인' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/d/inquiry/conversations/c1/send-recovery')
    expect(JSON.parse(init.body)).toEqual({ resolution: 'RELEASE', actionId: 'act1' })
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('MARK_SENT 는 즉시 가능하고 권한 없음(403) 메시지를 보여 준다', async () => {
    fetchMock.mockResolvedValueOnce(res(403, { message: '권한이 없습니다' }))
    render(<InquiryDraftPanel c={unknown(1)} onChanged={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '보냈음으로 표시' }))
    fireEvent.click(await screen.findByRole('button', { name: '확인' }))
    await waitFor(() =>
      expect(JSON.parse(fetchMock.mock.calls[0][1].body).resolution).toBe('MARK_SENT')
    )
    expect(await screen.findByText('권한이 없습니다')).toBeTruthy()
  })
})

describe('초안 다시 만들기 덮어쓰기 확인', () => {
  it('편집하지 않았으면 확인창 없이 바로 요청한다', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }))
    render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '초안 다시 만들기' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(fetchMock.mock.calls[0][0]).toBe('/api/d/inquiry/conversations/c1/regenerate')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('편집했으면 확인창을 거친 뒤에만 요청한다', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }))
    render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
    fireEvent.change(screen.getByLabelText('답장 내용'), { target: { value: '고친 내용' } })
    fireEvent.click(screen.getByRole('button', { name: '초안 다시 만들기' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('고친 내용이 사라집니다. 새 초안으로 바꿀까요?')
    expect(fetchMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '다시 만들기' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls[0][0]).toBe('/api/d/inquiry/conversations/c1/regenerate')
  })
})

describe('발송 메일함은 replyMailbox, 복구는 senderMailbox', () => {
  it('발신 줄·확인창은 replyMailbox 를 쓴다', async () => {
    const c = {
      ...base,
      senderMailbox: { emailAddress: 'old@x.kr', status: 'ACTIVE' as const },
      replyMailbox: { emailAddress: 'new@x.kr', status: 'ACTIVE' as const },
    }
    render(<InquiryDraftPanel c={c} onChanged={jest.fn()} />)
    expect(screen.getByText(/new@x\.kr에서/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '발송' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('new@x.kr에서 k***@gmail.com에게 발송합니다.')
    expect(dialog.textContent).not.toContain('old@x.kr')
  })

  it('결과 불명 복구 안내는 묶인 senderMailbox 를 쓴다', () => {
    const c: DraftConversation = {
      ...base,
      sendState: 'UNKNOWN',
      sendLockActionId: 'act1',
      sendAttemptAt: new Date().toISOString(),
      senderMailbox: { emailAddress: 'old@x.kr', status: 'ACTIVE' },
      replyMailbox: { emailAddress: 'new@x.kr', status: 'ACTIVE' },
    }
    render(<InquiryDraftPanel c={c} onChanged={jest.fn()} />)
    expect(screen.getByText(/old@x\.kr 보낸편지함을 확인해 주세요/)).toBeTruthy()
  })

  it('메일함이 없으면 확인창에 별도 문장을 보여 준다', async () => {
    render(<InquiryDraftPanel c={{ ...base, replyMailbox: null }} onChanged={jest.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '발송' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog.textContent).toContain('발신 메일함이 연결되지 않아 보내지 못할 수 있습니다.')
    expect(dialog.textContent).not.toContain('응대 설정에서 연결합니다')
  })
})

describe('항상 보이는 영역과 「알림」', () => {
  const noWarn = { ...base.latestDraft!, missingInfo: [] }
  const reauth = { emailAddress: 'a@b.kr', status: 'REAUTH_REQUIRED' as const }
  const failed = { ...noWarn, action: { status: 'FAILED', error: '채널 오류' } }
  const T = {
    unknown: '발송 결과를 확인하지 못했습니다',
    sending: '발송 중입니다',
    slack: 'Slack에서 이미 승인됨',
    reauth: '발신 메일함을 다시 연결해야 합니다',
    failed: '마지막 발송에 실패했습니다',
  }
  const cases: [string, Partial<DraftConversation>, string[], string[]][] = [
    [
      'UNKNOWN+REAUTH',
      { sendState: 'UNKNOWN', replyMailbox: reauth, latestDraft: noWarn },
      [T.unknown],
      [T.reauth],
    ],
    ['SENDING+FAILED', { sendState: 'SENDING', latestDraft: failed }, [T.sending], [T.failed]],
    [
      'Slack 승인+REAUTH',
      {
        replyMailbox: reauth,
        latestDraft: { ...noWarn, action: { status: 'APPROVED', error: null } },
      },
      [T.slack],
      [T.reauth],
    ],
    ['REAUTH+FAILED', { replyMailbox: reauth, latestDraft: failed }, [T.reauth], [T.failed]],
    ['경고 없음', { latestDraft: noWarn }, [], []],
  ]
  it.each(cases)('%s', (_n, patch, top, folded) => {
    render(<InquiryDraftPanel c={{ ...base, ...patch }} onChanged={jest.fn()} />)
    for (const t of top) expect(screen.getByText(t)).toBeTruthy()
    for (const t of folded) expect(screen.queryByText(t)).toBeNull()
    if (folded.length === 0) {
      expect(screen.queryByRole('button', { name: /^알림/ })).toBeNull()
      return
    }
    fireEvent.click(screen.getByRole('button', { name: `알림 ${folded.length}건` }))
    for (const t of folded) expect(screen.getByText(t)).toBeTruthy()
  })

  it('FAILED+notice: 발송 실패 경고는 숨기고 알림은 없다', async () => {
    fetchMock.mockResolvedValueOnce(res(500, { message: '서버 오류' }))
    render(<InquiryDraftPanel c={{ ...base, latestDraft: failed }} onChanged={jest.fn()} />)
    expect(screen.getByText(T.failed)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '초안 다시 만들기' }))
    await screen.findByText('처리하지 못했습니다')
    expect(screen.queryByText(T.failed)).toBeNull()
    expect(screen.queryByRole('button', { name: /^알림/ })).toBeNull()
  })

  it('확인이 필요한 내용은 본문 입력칸 바로 위에 있다', () => {
    render(<InquiryDraftPanel c={base} onChanged={jest.fn()} />)
    const warn = screen.getByText('확인이 필요한 내용')
    const area = screen.getByLabelText('답장 내용')
    expect(warn.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(warn.closest('div.space-y-1\\.5')).toBe(area.closest('div.space-y-1\\.5'))
  })
})

describe('워크덱 기본 발송', () => {
  const wd = (over = {}) => ({
    ...base,
    replyMailbox: null,
    senderMailbox: null,
    workdeckSender: {
      fromAddress: 'reply@reply.workdeck.work',
      replyTo: 'cs@meaninglab.kr',
      available: true,
      ...over,
    },
  })
  const sendButton = () => screen.getByRole('button', { name: '발송' }) as HTMLButtonElement

  it('발송 방식·회신 주소·마스킹 수신자를 보여 주고 발송할 수 있다', () => {
    render(<InquiryDraftPanel c={wd()} onChanged={jest.fn()} />)
    expect(screen.getByText(/워크덱 기본 발송 · 회신: cs@meaninglab\.kr/)).toBeTruthy()
    expect(sendButton().disabled).toBe(false)
  })

  it.each([
    ['SENDING', /자동으로 발송 결과를 확인하는 중/],
    ['FAILED_UNKNOWN', /운영팀 확인이 필요합니다/],
    ['SENT', /기록을 맞추는 중/],
  ])('결과 불명 + 워크덱 기록 %s → 보낸편지함·수동 복구 대신 전용 안내', (status, text) => {
    render(
      <InquiryDraftPanel
        c={{ ...wd(), sendState: 'UNKNOWN', sendLockActionId: 'a1', workdeckDelivery: { status } }}
        onChanged={jest.fn()}
      />
    )
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.queryByText(/보낸편지함을 확인해 주세요/)).toBeNull()
    expect(screen.queryByRole('button', { name: '안 갔음, 다시 보낼 수 있게' })).toBeNull()
  })

  it('회신 주소가 없으면 발송 버튼을 끄고 입력 링크로 안내한다', () => {
    render(
      <InquiryDraftPanel
        c={{ ...wd({ replyTo: null }), latestDraft: { ...base.latestDraft!, action: null } }}
        onChanged={jest.fn()}
      />
    )
    expect(sendButton().disabled).toBe(true)
    expect(screen.getByRole('link', { name: '회사·브랜드에서 이메일 입력' })).toBeTruthy()
  })

  it('기능이 꺼져 있으면(준비 중) 발송 버튼을 끈다', () => {
    render(<InquiryDraftPanel c={wd({ available: false })} onChanged={jest.fn()} />)
    expect(sendButton().disabled).toBe(true)
    expect(screen.getByText(/준비 중이라 지금은 보낼 수 없습니다/)).toBeTruthy()
  })
})

describe('보낸 답장 카드 — 발송 방식별 전달 안내', () => {
  const HINT = '반송·전달 여부는 그 Gmail 메일함에서 확인하세요'
  const sentConv = (m: Record<string, unknown>) =>
    ({
      ...base,
      status: 'REPLIED',
      latestDraft: null,
      messages: [{ id: 'm1', direction: 'OUTBOUND_SENT', bodyText: '보냈다', ...m }],
    }) as unknown as DraftConversation

  it('워크덱 발송 + 반송이면 Gmail 안내 대신 반송됨을 보여 준다', () => {
    render(
      <InquiryDraftPanel
        c={sentConv({ aiMeta: { sentMail: { via: 'workdeck' } }, delivery: { status: 'BOUNCED' } })}
        onChanged={jest.fn()}
      />
    )
    expect(screen.getByText(/워크덱 기본 발송으로 보냈습니다/)).toBeTruthy()
    expect(screen.getByText(/반송됨/)).toBeTruthy()
    expect(screen.queryByText(HINT)).toBeNull()
  })

  it('Gmail 발송이면 기존 Gmail 안내를 그대로 보여 준다', () => {
    render(
      <InquiryDraftPanel
        c={sentConv({ aiMeta: { sentMail: { via: 'gmail' } } })}
        onChanged={jest.fn()}
      />
    )
    expect(screen.getByText(HINT)).toBeTruthy()
    expect(screen.queryByText(/워크덱 기본 발송으로 보냈습니다/)).toBeNull()
  })
})

describe('보류', () => {
  const held: DraftConversation = {
    ...base,
    status: 'ON_HOLD',
    holdReason: '결제 확인 대기',
    heldAt: '2026-12-10T01:00:00.000Z',
    rawRetentionUntil: '2027-12-10T01:00:00.000Z',
  }

  it('보류 버튼 → 이유 필수 → hold POST·토스트·갱신', async () => {
    const onChanged = jest.fn()
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }))
    render(<InquiryDraftPanel c={{ ...base, status: 'NEEDS_REPLY' }} onChanged={onChanged} />)
    fireEvent.click(screen.getByRole('button', { name: '보류' }))
    expect(await screen.findByRole('heading', { name: '보류' })).toBeTruthy()
    const input = screen.getByLabelText('이유 *') as HTMLTextAreaElement
    expect(input.maxLength).toBe(200)
    const confirm = screen.getByRole('button', { name: '보류하기' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    fireEvent.change(input, { target: { value: '결제 확인 대기' } })
    fireEvent.click(confirm)
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/d/inquiry/conversations/c1/hold',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ reason: '결제 확인 대기' }),
      })
    )
    expect(toast.success).toHaveBeenCalledWith('보류했습니다')
  })

  it('원문이 파기된 문의에는 보류 버튼이 없다', () => {
    render(
      <InquiryDraftPanel
        c={{ ...base, rawPurgedAt: '2027-12-11T00:00:00.000Z', rawRetentionUntil: null }}
        onChanged={jest.fn()}
      />
    )
    expect(screen.queryByRole('button', { name: '보류' })).toBeNull()
  })

  it('보류 중이면 배너·보류 해제를 보이고 보류·초안 다시 만들기는 없다', async () => {
    const onChanged = jest.fn()
    fetchMock.mockResolvedValueOnce(res(200, { ok: true }))
    render(<InquiryDraftPanel c={held} onChanged={onChanged} />)
    expect(screen.getByText('보류 중')).toBeTruthy()
    expect(screen.getByText(/결제 확인 대기/)).toBeTruthy()
    expect(screen.getByText(/원문 보관 기한/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '보류' })).toBeNull()
    expect(screen.queryByRole('button', { name: '초안 다시 만들기' })).toBeNull()
    expect((screen.getByRole('button', { name: '발송' }) as HTMLButtonElement).disabled).toBe(false)
    expect(screen.getByRole('button', { name: '답장 없이 완료' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '보류 해제' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/d/inquiry/conversations/c1/unhold',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('원문이 파기됐으면 안내를 보이고 발송을 막는다', () => {
    render(
      <InquiryDraftPanel
        c={{ ...held, rawPurgedAt: '2027-12-11T00:00:00.000Z', rawRetentionUntil: null }}
        onChanged={jest.fn()}
      />
    )
    expect(
      screen.getByText(
        '원문이 보관 기한이 지나 파기되어 답장할 수 없어요 — 「답장 없이 완료」로 정리하세요'
      )
    ).toBeTruthy()
    expect((screen.getByRole('button', { name: '발송' }) as HTMLButtonElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: '답장 없이 완료' }) as HTMLButtonElement).disabled
    ).toBe(false)
  })
})
