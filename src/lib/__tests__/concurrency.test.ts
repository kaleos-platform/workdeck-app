/** @jest-environment node */
import { withTxRetry } from '../concurrency'

const p2034 = Object.assign(new Error('conflict'), { code: 'P2034' })
const deadlock = Object.assign(new Error('raw'), { code: 'P2010', meta: { code: '40P01' } })
const serialization = Object.assign(new Error('raw'), { code: 'P2010', meta: { code: '40001' } })

describe('withTxRetry', () => {
  it('성공하면 한 번만 실행한다', async () => {
    const fn = jest.fn().mockResolvedValue('ok')
    await expect(withTxRetry(fn)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['P2034', p2034],
    ['40P01', deadlock],
    ['40001', serialization],
  ])('%s 는 다시 시도해 성공한다', async (_n, err) => {
    const fn = jest.fn().mockRejectedValueOnce(err).mockResolvedValue('ok')
    await expect(withTxRetry(fn)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('3회 모두 실패하면 마지막 예외를 그대로 올린다', async () => {
    const fn = jest.fn().mockRejectedValue(p2034)
    await expect(withTxRetry(fn)).rejects.toBe(p2034)
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('재시도 대상이 아닌 오류는 바로 올린다', async () => {
    const other = Object.assign(new Error('x'), { code: 'P2002' })
    const rawOther = Object.assign(new Error('x'), { code: 'P2010', meta: { code: '23505' } })
    for (const err of [other, rawOther, new Error('plain')]) {
      const fn = jest.fn().mockRejectedValue(err)
      await expect(withTxRetry(fn)).rejects.toBe(err)
      expect(fn).toHaveBeenCalledTimes(1)
    }
  })
})
