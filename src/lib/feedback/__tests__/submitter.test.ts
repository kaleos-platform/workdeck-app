import { submitterOf } from '../submitter'

describe('submitterOf', () => {
  it('agentLabel 이 있으면 에이전트 접수', () => {
    expect(submitterOf('에밀리', null)).toEqual({ kind: 'agent', label: '에밀리' })
  })
  it('사용자 접수는 이메일을 쓴다', () => {
    expect(submitterOf(null, 'a@b.c')).toEqual({ kind: 'user', label: 'a@b.c', email: 'a@b.c' })
  })
  it('user 도 label 도 없는 행(방어) / 이메일 없는 사용자는 "(이메일 없음)" 사용자 표시', () => {
    expect(submitterOf(null, null)).toEqual({
      kind: 'user',
      label: '(이메일 없음)',
      email: undefined,
    })
    expect(submitterOf(null, undefined).label).toBe('(이메일 없음)')
  })
})
