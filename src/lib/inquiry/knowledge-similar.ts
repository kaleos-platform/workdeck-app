/**
 * 답 못한 질문 요약과 비슷한 기존 항목 — 글자 2개 조각(bigram) 겹침. AI 를 쓰지 않는다.
 * 틀린 항목을 고치기 칸에 불러오지 않도록 보수적으로 거른다.
 */

// 요약 문장에 으레 붙는 말 — 겹침으로 치지 않는다
const FILLER = /^(문의|고객|질문|요청|묻|궁금|여부|방법|관련|가능|안내)/
const MIN_SCORE = 0.25
const MIN_SHARED = 2

function bigrams(text: string, skip?: RegExp): Set<string> {
  const out = new Set<string>()
  for (const word of text.toLowerCase().match(/[가-힣a-z0-9]+/g) ?? []) {
    if (skip?.test(word)) continue
    for (let i = 0; i < word.length - 1; i++) out.add(word.slice(i, i + 2))
  }
  return out
}

/** brandId = 문의의 브랜드. 그 브랜드와 공통 항목만 본다 */
export function rankSimilarItems<
  T extends { brandId: string | null; question: string; answer: string },
>(text: string, items: T[], brandId: string | null, limit = 3): T[] {
  const query = [...bigrams(text, FILLER)]
  if (!query.length) return []
  return items
    .filter((item) => item.brandId === null || item.brandId === brandId)
    .map((item) => {
      const target = bigrams(`${item.question} ${item.answer}`)
      const shared = query.filter((g) => target.has(g)).length
      return { item, shared, score: shared / query.length }
    })
    .filter((c) => c.shared >= Math.min(MIN_SHARED, query.length) && c.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((c) => c.item)
}
