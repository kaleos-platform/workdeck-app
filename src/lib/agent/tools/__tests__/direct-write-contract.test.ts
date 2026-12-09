/** @jest-environment node */
// 승인 큐를 거치지 않는 쓰기(directWrite)와 승인 큐 경유 쓰기의 분류를 고정한다. 새 write 도구는 여기서 분류를 강제당한다.
jest.mock('@/lib/prisma', () => ({ prisma: {} }))
import { toolDefinitions } from '../index'

const DIRECT = ['feedback_submit', 'sc_request_post', 'slack_post']
const QUEUED = [
  'ads_approve_execution_task',
  'ads_trigger_analysis',
  'browser_propose_cafe24_dev_check',
  'finance_classify_transactions',
  'finance_create_class_rule',
  'google_marketing_propose_action',
  'hiring_propose_posting_draft',
  'hiring_propose_posting_update',
  'meta_ads_propose_action',
  'sc_propose_post',
  'sc_propose_setup',
  'secret_http_propose',
  'sellerhub_create_reorder_plan',
  'sellerhub_propose_keyword_update',
  'sellerhub_propose_stock_adjustment',
]

describe('direct-write 계약', () => {
  const writes = toolDefinitions.filter((t) => t.mode === 'write')
  it('모든 mode write 도구가 분류돼 있다', () => {
    expect(writes.map((t) => t.name).sort()).toEqual([...DIRECT, ...QUEUED].sort())
  })
  it('directWrite 표시는 직접 쓰기 도구에만 있다', () => {
    expect(
      writes
        .filter((t) => t.directWrite)
        .map((t) => t.name)
        .sort()
    ).toEqual(DIRECT)
    expect(toolDefinitions.filter((t) => t.mode === 'read' && t.directWrite)).toEqual([])
  })
})
