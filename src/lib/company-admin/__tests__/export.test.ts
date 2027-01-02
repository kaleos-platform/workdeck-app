import { type ExportItem, exportCsv, splitBundles, zipPaths } from '../export'

const MB = 1024 * 1024
const items = (n: number, sizeBytes: number) =>
  Array.from({ length: n }, (_, i) => ({ id: String(i), sizeBytes }))
const doc = (id: string, over: Partial<ExportItem> = {}): ExportItem => ({
  id,
  kind: 'CONTRACT',
  title: id,
  fileName: '계약.pdf',
  sizeBytes: 1,
  issuedAt: null,
  expiresAt: null,
  sensitive: false,
  version: 1,
  latest: true,
  ...over,
})

it('묶음은 파일 500개·200MB 경계에서 나뉜다', () => {
  expect(splitBundles([])).toEqual([])
  expect(splitBundles(items(500, 1)).map((b) => b.length)).toEqual([500])
  expect(splitBundles(items(501, 1)).map((b) => b.length)).toEqual([500, 1])
  expect(splitBundles(items(10, 20 * MB)).map((b) => b.length)).toEqual([10])
  expect(splitBundles(items(11, 20 * MB)).map((b) => b.length)).toEqual([10, 1])
})

it('zip 안 이름은 겹치지 않고 경로 문자를 없앤다', () => {
  const paths = zipPaths([
    doc('a'),
    doc('b'),
    doc('c', { fileName: '계약 (2).pdf' }),
    doc('d', { fileName: '../../x\\y.pdf' }),
  ])
  expect([...paths.values()]).toEqual([
    '계약서/계약.pdf',
    '계약서/계약 (2).pdf',
    '계약서/계약 (2) (2).pdf',
    '계약서/__.._x_y.pdf',
  ])
})

it('목록.csv 는 BOM·따옴표·수식 방지를 하고 받지 못한 파일을 포함으로 적지 않는다', () => {
  const list = [doc('a', { title: '=1+1' }), doc('b', { title: '"따옴표", 쉼표' })]
  const csv = exportCsv(list, zipPaths(list), new Set(['b']))
  const [head, first, second] = csv.split('\r\n')
  expect(head.startsWith('\uFEFF"분류"')).toBe(true)
  expect(first).toContain(`"'=1+1","계약서/계약.pdf"`)
  expect(first.endsWith('"포함"')).toBe(true)
  expect(second).toContain(`"""따옴표"", 쉼표",""`)
  expect(second.endsWith('"받지 못함"')).toBe(true)
})
