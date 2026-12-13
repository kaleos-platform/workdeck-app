// 입력 배열을 limit개씩 동시 처리하며 입력 순서를 보존해 결과 반환
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

/** 재시도해도 안전한 DB 충돌인가 — Prisma P2034(쓰기 충돌·교착), raw 쿼리 오류 P2010 중 40P01(교착)·40001(직렬화 실패). */
export function isRetryableTxError(err: unknown): boolean {
  const e = err as { code?: unknown; meta?: { code?: unknown } } | null
  if (e?.code === 'P2034') return true
  return e?.code === 'P2010' && (e.meta?.code === '40P01' || e.meta?.code === '40001')
}

/**
 * 트랜잭션 함수를 교착·직렬화 실패 때 다시 실행한다(최대 attempts 회, 20~100ms 무작위 대기).
 * fn 은 모든 단계가 멱등(조건부 전이·멱등 키)이어야 한다. 마지막 시도가 실패하면 예외를 그대로 올린다.
 */
export async function withTxRetry<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number } = {}
): Promise<T> {
  const attempts = opts.attempts ?? 3
  for (let i = 1; ; i++) {
    try {
      return await fn()
    } catch (err) {
      if (i >= attempts || !isRetryableTxError(err)) throw err
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 80))
    }
  }
}
