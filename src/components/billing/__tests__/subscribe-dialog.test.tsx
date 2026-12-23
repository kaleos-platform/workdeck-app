import { render, screen } from '@testing-library/react'
import { SubscribeDialog } from '../subscribe-dialog'

test('카드 등록 실패로 돌아오면 사유를 카드 등록 단계에 텍스트로 보여 준다', () => {
  render(
    <SubscribeDialog
      target={{
        decks: [{ id: 'recruiting', name: '모집 관리', monthlyPrice: 20000, listPrice: 20000 }],
        isAddition: false,
      }}
      cardSummary={null}
      returnTo="/my-deck?subscribe=recruiting"
      returnError="<b>카드 등록을 취소하셨습니다</b>"
      onCancel={() => {}}
      onConfirm={() => {}}
    />
  )
  expect(screen.getByText('<b>카드 등록을 취소하셨습니다</b>')).toBeInTheDocument()
})
