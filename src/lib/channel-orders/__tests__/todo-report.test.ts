import type { Finding, Verdict } from '../reconcile'
import { ago, buildTodoReport, slotOf, type ChannelOutcome } from '../reconcile-run'

const NOW = new Date('2026-12-15T00:00:00.000Z') // 09:00 KST
const hAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000)
const empty = (): Verdict => ({ A: [], B: [], C: [], D: [], E: [], F: [] })
const f = (key: string, extra: Partial<Finding> = {}): Finding => ({
  ref: key,
  note: '',
  key,
  productName: `상품${key}`,
  paidAt: hAgo(50),
  ...extra,
})
const judged = (v: Partial<Verdict>, old: Finding[] = [], id = 'ch1'): ChannelOutcome => ({
  channel: `스토어${id}(naver)`,
  channelId: id,
  mode: 'judge',
  verdict: { ...empty(), ...v },
  old,
})
const text = (r: ReturnType<typeof buildTodoReport>) =>
  (r?.blocks as Array<{ text: { text: string } }>).map((b) => b.text.text).join('\n')
const build = (outcomes: ChannelOutcome[], slot: 'am' | 'pm' = 'am', reported?: string[]) =>
  buildTodoReport({ outcomes, now: NOW, slot, spaceId: 's1', reportedKeys: new Set(reported) })

describe('buildTodoReport', () => {
  it('B 와 E 에 같은 주문 → B 묶음에 한 번 + 출고 기한 경고, E 묶음엔 없음', () => {
    const r = build([
      judged({
        B: [f('1001')],
        E: [
          f('1001', { dueAt: hAgo(30) }),
          f('1001', { dueAt: hAgo(30) }),
          f('2002', { dueAt: hAgo(5) }),
        ],
      }),
    ])
    const t = text(r)
    expect(t.match(/ · 1001 · /g)).toHaveLength(1)
    expect(t).toContain('⚠ 출고 기한 1일 지남')
    expect(t).toContain('2일 전 결제')
    expect(t).toContain('*등록했지만 채널에 송장이 안 들어간 주문* 1건')
    expect(t).toContain('기한 5시간 지남')
    expect(r?.shownKeys.sort()).toEqual(['ch1|1001', 'ch1|2002'])
  })

  it('묶음 순서 B→E→A→D→오래된, A 는 등록 대조만, C·F·수집 내부 A 제외, A~F 기호 없음', () => {
    const t = text(
      build([
        judged(
          {
            D: [f('4')],
            A: [
              f('3', { code: 'qty_lt_excel', registered: 2, channelQty: 1 }),
              f('31', { code: 'excel_missing_in_obs', productName: undefined, paidAt: undefined }),
              f('9', { code: 'scan_vs_obs' }),
            ],
            C: [f('7')],
            F: [f('8')],
            E: [f('2', { dueAt: hAgo(1) })],
            B: [f('1')],
          },
          [f('5', { paidAt: hAgo(24 * 40) })]
        ),
      ])
    )
    const order = [
      '배송 등록 안 된',
      '송장이 안 들어간',
      '채널과 다른',
      '취소됐는데',
      '오래된 미처리',
    ].map((s) => t.indexOf(s))
    expect(order.every((x) => x >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(t).toContain('등록 2개 · 채널 1개')
    expect(t).toContain('등록했는데 채널 주문에 없음')
    expect(t).toContain('40일 전 결제')
    for (const k of ['상품7', '상품8', '상품9']) expect(t).not.toContain(k)
    expect(t).not.toMatch(/(^|\s)[A-F]\s\d/)
    expect(t).toContain('/d/seller-ops/shipping/registration?spaceId=s1|워크덱에서 열기>')
  })

  it('0건 채널·0건 묶음은 안 보이고, 판정 불가 채널은 맨 아래 한 줄', () => {
    const t = text(
      build([
        judged({ B: [f('1')] }),
        judged({}, [], 'ch2'),
        {
          channel: '쿠팡(coupang)',
          channelId: 'ch3',
          mode: 'unjudgeable',
          reasons: ['scan_missing', 'cursor_lag'],
        },
      ])
    )
    expect(t).not.toContain('스토어ch2')
    expect(t).not.toContain('채널과 다른')
    expect(t.trim().split('\n').at(-1)).toBe(
      '수집 문제로 확인 못 한 채널: 쿠팡(coupang)(전수 조회 없음, 수집 지연)'
    )
  })

  it('오전 할 일 0건: 판정 채널이 있으면 「주문 처리 이상 없음」, 판정 불가뿐이면 그 문구 없음', () => {
    expect(text(build([judged({ C: [f('7')], F: [f('8')] })]))).toBe('주문 처리 이상 없음')
    const onlyBad = text(
      build([
        { channel: 'x(naver)', channelId: 'c', mode: 'unjudgeable', reasons: ['scan_missing'] },
      ])
    )
    expect(onlyBad).not.toContain('이상 없음')
    expect(onlyBad).toContain('수집 문제로 확인 못 한 채널')
  })

  it('오후: 오늘 이미 보낸 항목은 빼고, 새 할 일이 없으면 null', () => {
    const o = [judged({ B: [f('1'), f('2')] })]
    const r = build(o, 'pm', ['ch1|1'])
    expect(text(r)).toContain('오전 이후 새로 생긴 할 일')
    expect(text(r)).not.toContain('상품1')
    expect(r?.shownKeys).toEqual(['ch1|2'])
    expect(build(o, 'pm', ['ch1|1', 'ch1|2'])).toBeNull()
    expect(build([judged({})], 'pm')).toBeNull()
    // 오전에 B 로 보낸 주문이 오후에 E 로 옮겨가도 신규가 아니다
    expect(build([judged({ E: [f('1', { dueAt: hAgo(2) })] })], 'pm', ['ch1|1'])).toBeNull()
  })

  it('긴 입력도 section 마다 3000자 이내, 묶음당 20건 + 외 N건', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      f(`${'9'.repeat(40)}${i}`, { productName: '아주긴상품명<&>'.repeat(20) })
    )
    const r = build([judged({ B: many, E: many.map((x) => ({ ...x, key: `e${x.key}` })) })])
    for (const b of r!.blocks as Array<{ text: { text: string } }>)
      expect(b.text.text.length).toBeLessThanOrEqual(3000)
    expect(text(r)).toContain('외 40건')
    expect(r!.shownKeys).toHaveLength(40)
    expect(text(r)).not.toContain('<&>')
  })

  it('ago: 1일 미만은 시간, 이상은 일 / slotOf: KST 12시 기준', () => {
    expect(ago(hAgo(5), NOW)).toBe('5시간')
    expect(ago(hAgo(49), NOW)).toBe('2일')
    expect(slotOf(NOW)).toBe('am')
    expect(slotOf(new Date('2026-12-15T09:00:00.000Z'))).toBe('pm')
  })
})
