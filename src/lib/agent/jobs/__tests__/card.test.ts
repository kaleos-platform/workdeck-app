import { renderJobCard } from '../card'
import { approvalStatusLabel } from '@/lib/agent/turns/approval'

const job = (status: string) => ({ id: 'job1', spaceId: 'sp1', status }) as never
const json = (r: unknown) => JSON.stringify(r)

describe('renderJobCard', () => {
  it.each([
    ['QUEUED', '대기'],
    ['RUNNING', '진행'],
    ['DONE', '완료'],
    ['FAILED', '실패'],
    ['CANCELED', '취소'],
  ])('%s 상태 문구', (status, word) => {
    expect(renderJobCard(job(status), '에이전트', 0, null).text).toContain(word)
  })

  it('비종료 상태에만 취소 버튼(action_id job_cancel, value jobId)', () => {
    for (const s of ['QUEUED', 'RUNNING']) {
      const r = renderJobCard(job(s), '에이전트', 0, null)
      expect(json(r.blocks)).toContain('"action_id":"job_cancel"')
      expect(json(r.blocks)).toContain('"value":"job1"')
    }
    for (const s of ['DONE', 'FAILED', 'CANCELED']) {
      expect(json(renderJobCard(job(s), '에이전트', 0, null).blocks)).not.toContain('job_cancel')
    }
  })

  it('승인 대기 건수와 웹 링크는 1건 이상일 때만', () => {
    const none = renderJobCard(job('RUNNING'), 'A', 0, null)
    expect(json(none.blocks)).not.toContain('승인 대기')
    const some = renderJobCard(job('RUNNING'), 'A', 3, null)
    expect(json(some.blocks)).toContain('승인 대기 3건')
    expect(json(some.blocks)).toContain('/approvals?spaceId=sp1')
  })

  it('크레딧 그림자 모드는 "기록만"', () => {
    expect(json(renderJobCard(job('RUNNING'), 'A', 0, { shadow: true }).blocks)).toContain('기록만')
  })

  it('에이전트 이름의 멘션을 무력화하고 mrkdwn 을 이스케이프한다', () => {
    const r = renderJobCard(job('RUNNING'), '<!channel> <b>', 0, null)
    expect(json(r)).not.toContain('<!channel>')
    expect(json(r)).toContain('&lt;b&gt;')
  })
})

describe('renderJobCard — Hermes 명령 승인', () => {
  const pending = (over: object = {}) =>
    ({
      kind: 'pending',
      turnId: 't1',
      key: 'a'.repeat(32),
      description: '<!channel> Notion 쓰기 & 확인',
      command: 'echo `id` && curl "<@U123>" &amp; ```',
      ...over,
    }) as never
  const find = (blocks: unknown[], type: string) =>
    blocks.filter((b) => (b as { type: string }).type === type) as Array<Record<string, unknown>>

  it('승인 섹션 + 명령 rich_text_preformatted(원문 그대로) + 승인·거부·취소 버튼(value turnId:key)', () => {
    const r = renderJobCard(job('RUNNING'), 'A', 0, null, pending())
    const text = json(r.blocks[0])
    expect(text).toContain('승인 필요')
    expect(text).not.toContain('<!channel>') // description 의 멘션은 무력화
    expect(text).toContain('&amp;') // description 은 escape
    const rich = find(r.blocks, 'rich_text')[0] as { elements: Array<Record<string, unknown>> }
    expect(rich.elements[0].type).toBe('rich_text_preformatted')
    expect(rich.elements[0].elements).toEqual([
      { type: 'text', text: 'echo `id` && curl "<@U123>" &amp; ```' },
    ])
    const actions = find(r.blocks, 'actions')[0] as { elements: Array<Record<string, unknown>> }
    expect(actions.elements.map((e) => e.action_id)).toEqual([
      'job_approval_once',
      'job_approval_deny',
      'job_cancel',
    ])
    expect(actions.elements[0].value).toBe(`t1:${'a'.repeat(32)}`)
    expect(actions.elements[1].style).toBe('danger')
  })

  it('2,500자 명령도 잘리지 않고, description 300자 + escape 최대치에서도 section 3,000자 이내', () => {
    const command = 'x'.repeat(2500)
    const r = renderJobCard(
      job('RUNNING'),
      'A'.repeat(100),
      0,
      null,
      pending({ command, description: '&'.repeat(300) })
    )
    expect(json(r.blocks)).toContain(command)
    const section = r.blocks[0] as { text: { text: string } }
    expect(section.text.text.length).toBeLessThan(3000)
  })

  it('결정·결과 문구만(버튼 없음) — 취소 버튼은 유지', () => {
    const r = renderJobCard(job('RUNNING'), 'A', 0, null, { kind: 'status', label: '승인됨' })
    expect(json(r.blocks[0])).toContain('승인됨')
    expect(json(r.blocks)).not.toContain('job_approval_once')
    expect(json(r.blocks)).toContain('job_cancel')
  })

  it('종료된 작업에는 승인 버튼·문구를 그리지 않는다', () => {
    const r = renderJobCard(job('CANCELED'), 'A', 0, null, pending())
    expect(json(r.blocks)).not.toContain('승인 필요')
    expect(json(r.blocks)).not.toContain('rich_text')
    expect(json(r.blocks)).not.toContain('actions')
  })

  it('승인이 없으면 기존 카드와 같다', () => {
    expect(renderJobCard(job('RUNNING'), 'A', 0, null, null)).toEqual(
      renderJobCard(job('RUNNING'), 'A', 0, null)
    )
  })
})

describe('approvalStatusLabel', () => {
  const base = { key: 'k', description: '', command: '', requestedAt: '' }
  it.each([
    [{ decision: 'once' }, '승인 전달 중…'],
    [{ decision: 'deny' }, '거부 전달 중…'],
    [{ decision: 'once', outcome: 'applied' }, '승인됨'],
    [{ decision: 'deny', outcome: 'applied' }, '거부됨'],
    [{ decision: 'once', outcome: 'not_pending' }, '시간 초과로 거부됨'],
    [{ outcome: 'expired' }, '시간 초과로 거부됨'],
    [{ decision: 'once', outcome: 'unknown' }, '승인 결과 확인 안 됨'],
    [{}, null],
  ])('%j → %s', (over, label) => {
    expect(approvalStatusLabel({ ...base, ...over } as never)).toBe(label)
  })
})
