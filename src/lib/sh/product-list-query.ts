import { SELLER_HUB_PRODUCTS_LIST_PATH, getSellerHubProductPath } from '@/lib/deck-routes'

export type ProductListStatusFilter = 'ACTIVE' | 'INACTIVE' | 'all'

export type ProductListQueryState = {
  q: string
  group: string
  brand: string
  status: ProductListStatusFilter
  page: number
}

export const DEFAULT_PRODUCT_LIST_QUERY: ProductListQueryState = {
  q: '',
  group: 'all',
  brand: 'all',
  status: 'ACTIVE',
  page: 1,
}

/** 상세 주소에서 목록 검색 상태를 넘기는 쿼리 키 */
export const PRODUCT_LIST_RETURN_PARAM = 'list'

type ParamsLike = { get(name: string): string | null }

const STATUSES: ProductListStatusFilter[] = ['ACTIVE', 'INACTIVE', 'all']

/** URL 쿼리 → 목록 상태. 잘못된 값은 기본값으로 대체한다. */
export function parseProductListQuery(params: ParamsLike): ProductListQueryState {
  const status = params.get('status')
  const page = Number(params.get('page'))
  return {
    q: params.get('q') ?? '',
    group: params.get('group') || 'all',
    brand: params.get('brand') || 'all',
    status: STATUSES.includes(status as ProductListStatusFilter)
      ? (status as ProductListStatusFilter)
      : 'ACTIVE',
    page: Number.isSafeInteger(page) && page > 1 ? page : 1,
  }
}

/** 목록 상태 → URL 쿼리 문자열('?' 제외). 기본값은 생략한다. */
export function buildProductListQuery(state: ProductListQueryState): string {
  const params = new URLSearchParams()
  if (state.q.trim()) params.set('q', state.q)
  if (state.brand !== 'all') params.set('brand', state.brand)
  if (state.group !== 'all') params.set('group', state.group)
  if (state.status !== 'ACTIVE') params.set('status', state.status)
  if (state.page > 1) params.set('page', String(state.page))
  return params.toString()
}

/** 임의 쿼리 문자열을 허용된 키·값만 남긴 형태로 정규화한다. */
export function normalizeProductListQuery(raw: string | null | undefined): string {
  return buildProductListQuery(parseProductListQuery(new URLSearchParams(raw ?? '')))
}

export function getProductListHref(query: string): string {
  return query ? `${SELLER_HUB_PRODUCTS_LIST_PATH}?${query}` : SELLER_HUB_PRODUCTS_LIST_PATH
}

/** 목록 → 상세 이동 주소. 목록 상태가 기본값이 아니면 복귀용으로 함께 넘긴다. */
export function getProductDetailHrefFromList(productId: string, listQuery: string): string {
  const path = getSellerHubProductPath(productId)
  if (!listQuery) return path
  return `${path}?${new URLSearchParams({ [PRODUCT_LIST_RETURN_PARAM]: listQuery })}`
}

/**
 * 상세 「← 상품 목록」 주소. 넘어온 값은 경로가 아니라 쿼리로만 해석하고 허용 키만 다시
 * 조립하므로 항상 상품 목록 경로로 시작한다(오픈 리다이렉트 불가).
 */
export function getProductListReturnHref(returnParam: string | null | undefined): string {
  return getProductListHref(normalizeProductListQuery(returnParam))
}
