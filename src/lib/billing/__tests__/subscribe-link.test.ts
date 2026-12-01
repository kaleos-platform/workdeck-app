import { subscribeLinkPath } from '../subscribe-link'

test('구독 링크에 업무와 작업 공간이 함께 실린다', () => {
  expect(subscribeLinkPath('finance', 'sp_1')).toBe(
    '/settings/billing?subscribe=finance&space=sp_1'
  )
})
