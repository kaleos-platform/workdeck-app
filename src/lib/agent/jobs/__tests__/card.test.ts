import { renderJobCard } from '../card'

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
