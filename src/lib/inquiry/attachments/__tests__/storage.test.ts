/** @jest-environment node */
const getBucket = jest.fn()
const remove = jest.fn()
const createSignedUrl = jest.fn()
const from = jest.fn()
jest.mock('@/lib/supabase/admin', () => ({
  getSupabaseAdminClient: () => ({
    storage: { getBucket, from: (b: string) => (from(b), { remove, createSignedUrl }) },
  }),
}))

import { assertInquiryBucket, removeInquiryFiles, signInquiryFile } from '../storage'

const ok = { data: { public: false, file_size_limit: 1_048_576 }, error: null }

describe('assertInquiryBucket', () => {
  it('정상 버킷은 통과', async () => {
    getBucket.mockResolvedValue(ok)
    await expect(assertInquiryBucket()).resolves.toBeUndefined()
    expect(getBucket).toHaveBeenCalledWith('inquiry-files')
  })
  it.each([
    ['public', { data: { public: true, file_size_limit: 1_048_576 }, error: null }],
    ['limit 불일치', { data: { public: false, file_size_limit: 5_000_000 }, error: null }],
    ['error', { data: null, error: { message: 'x' } }],
    ['없음', { data: null, error: null }],
  ])('%s → throw', async (_n, res) => {
    getBucket.mockResolvedValue(res)
    await expect(assertInquiryBucket()).rejects.toThrow()
  })
})

describe('removeInquiryFiles', () => {
  it('빈 배열은 호출 없이 성공, 실패·예외 시 전체 경로를 failed로', async () => {
    expect(await removeInquiryFiles([])).toEqual({ failed: [] })
    remove.mockResolvedValueOnce({ error: null })
    expect(await removeInquiryFiles(['a'])).toEqual({ failed: [] })
    remove.mockResolvedValueOnce({ error: { message: 'x' } })
    expect(await removeInquiryFiles(['a', 'b'])).toEqual({ failed: ['a', 'b'] })
    remove.mockRejectedValueOnce(new Error('net'))
    expect(await removeInquiryFiles(['a'])).toEqual({ failed: ['a'] })
  })
  it('1000개씩 나눠 호출하고 실패 경로를 합산', async () => {
    remove.mockClear()
    const paths = Array.from({ length: 1001 }, (_, i) => `p${i}`)
    remove.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: { message: 'x' } })
    expect(await removeInquiryFiles(paths)).toEqual({ failed: ['p1000'] })
    expect(remove).toHaveBeenCalledTimes(2)
    expect(remove.mock.calls[0][0]).toHaveLength(1000)
  })
})

describe('signInquiryFile', () => {
  it('성공 시 URL, 실패 시 null', async () => {
    createSignedUrl.mockResolvedValueOnce({ data: { signedUrl: 'u' }, error: null })
    expect(await signInquiryFile('p')).toBe('u')
    expect(createSignedUrl).toHaveBeenCalledWith('p', 600)
    expect(from).toHaveBeenCalledWith('inquiry-files')
    createSignedUrl.mockResolvedValueOnce({ data: null, error: { message: 'x' } })
    expect(await signInquiryFile('p')).toBeNull()
    createSignedUrl.mockRejectedValueOnce(new Error('net'))
    expect(await signInquiryFile('p')).toBeNull()
  })
})
