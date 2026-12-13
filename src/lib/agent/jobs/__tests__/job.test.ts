/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({ prisma: {} }))

import { jobsEnabledFor } from '../job'

describe('jobsEnabledFor', () => {
  const orig = { ...process.env }
  afterEach(() => {
    process.env = { ...orig }
  })

  it('플래그가 꺼져 있으면(기본) 목록에 있어도 false', () => {
    delete process.env.AGENT_JOBS_ENABLED
    process.env.AGENT_JOBS_SPACE_IDS = 's1'
    expect(jobsEnabledFor('s1')).toBe(false)
    process.env.AGENT_JOBS_ENABLED = 'true'
    expect(jobsEnabledFor('s1')).toBe(false) // '1' 만 켠다
  })

  it('켜져 있어도 목록 밖·빈 목록이면 false', () => {
    process.env.AGENT_JOBS_ENABLED = '1'
    delete process.env.AGENT_JOBS_SPACE_IDS
    expect(jobsEnabledFor('s1')).toBe(false)
    process.env.AGENT_JOBS_SPACE_IDS = 's2'
    expect(jobsEnabledFor('s1')).toBe(false)
  })

  it('켜져 있고 쉼표 목록(공백 허용)에 있으면 true', () => {
    process.env.AGENT_JOBS_ENABLED = '1'
    process.env.AGENT_JOBS_SPACE_IDS = 's2, s1 ,s3'
    expect(jobsEnabledFor('s1')).toBe(true)
    expect(jobsEnabledFor('s4')).toBe(false)
  })
})
