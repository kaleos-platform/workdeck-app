import {
  ALL_SCOPES,
  canPostSlack,
  isDeckWriteScope,
  parseScopes,
  parseStoredScopes,
  roleCeiling,
} from '../principal'

const LEGACY = ['draft:create', 'slack:write', 'browser:read', 'browser:write']

describe('parseScopes', () => {
  it('secret:env는 유효한 scope다', () => {
    expect(parseScopes(['secret:env'])).toEqual(['secret:env'])
  })
  it.each(LEGACY)('폐지된 scope %s 는 새 입력으로 거부한다', (s) => {
    expect(() => parseScopes([s])).toThrow('알 수 없는 scope')
    expect(ALL_SCOPES).not.toContain(s)
  })
})

describe('parseStoredScopes', () => {
  it('저장된 폐지 scope 4개는 조용히 버리고 나머지는 남긴다', () => {
    expect(parseStoredScopes([...LEGACY, 'sellerhub:write', 'sellerhub:write'])).toEqual([
      'sellerhub:write',
    ])
  })
  it('폐지가 아닌 모르는 값은 여전히 거부한다', () => {
    expect(() => parseStoredScopes(['root:all'])).toThrow('알 수 없는 scope')
  })
})

describe('isDeckWriteScope / canPostSlack', () => {
  it('업무 *:write 만 deck 쓰기이고 secret:* 는 아니다', () => {
    expect(isDeckWriteScope('hiring:write')).toBe(true)
    expect(isDeckWriteScope('sellerhub:read')).toBe(false)
    expect(isDeckWriteScope('secret:write')).toBe(false)
    expect(isDeckWriteScope('secret:env')).toBe(false)
  })
  it('feedback:write 는 업무 쓰기가 아니라 slack_post 를 열지 않는다', () => {
    expect(parseStoredScopes(['feedback:write', 'ads:read'])).toEqual([
      'feedback:write',
      'ads:read',
    ])
    expect(isDeckWriteScope('feedback:write')).toBe(false)
    const only = ['feedback:write'] as const
    expect(canPostSlack({ actor: { type: 'agent', id: 'a' }, scopes: only })).toBe(false)
    expect(canPostSlack({ actor: { type: 'integration', id: 'a' }, scopes: only })).toBe(false)
  })
  it('agent·integration·user + 업무 쓰기 scope 만 허용, system 은 거부', () => {
    const w = ['ads:write'] as const
    expect(canPostSlack({ actor: { type: 'agent', id: 'a' }, scopes: w })).toBe(true)
    expect(canPostSlack({ actor: { type: 'integration', id: 'a' }, scopes: w })).toBe(true)
    expect(canPostSlack({ actor: { type: 'agent', id: 'a' }, scopes: ['ads:read'] })).toBe(false)
    expect(
      canPostSlack({ actor: { type: 'system', id: 'workdeck-agent' }, scopes: ALL_SCOPES })
    ).toBe(false)
    expect(canPostSlack({ actor: { type: 'user', id: 'u' }, scopes: ALL_SCOPES })).toBe(true)
  })
})

describe('roleCeiling', () => {
  it('OWNER·ADMIN 은 모든 scope', () => {
    expect(roleCeiling('OWNER')).toEqual(ALL_SCOPES)
    expect(roleCeiling('ADMIN')).toEqual(ALL_SCOPES)
  })
  it('MEMBER 는 secret:* 만 뺀 전부', () => {
    const c = roleCeiling('MEMBER')
    expect(c.some((s) => s.startsWith('secret:'))).toBe(false)
    expect(c).toHaveLength(ALL_SCOPES.filter((s) => !s.startsWith('secret:')).length)
    expect(c).toContain('finance:write')
  })
})
