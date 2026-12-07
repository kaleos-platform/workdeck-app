import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { PasswordInput } from '../password-input'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'

const toggle = () => screen.getByRole('button', { name: '비밀번호 보기' })

test('기본은 숨김 상태', () => {
  render(<PasswordInput placeholder="pw" />)
  expect(screen.getByPlaceholderText('pw')).toHaveAttribute('type', 'password')
  expect(toggle()).toHaveAttribute('aria-pressed', 'false')
})

test('클릭하면 보이고 다시 클릭하면 숨는다(이름 고정)', async () => {
  const user = userEvent.setup()
  render(<PasswordInput placeholder="pw" />)
  await user.click(toggle())
  expect(screen.getByPlaceholderText('pw')).toHaveAttribute('type', 'text')
  expect(toggle()).toHaveAttribute('aria-pressed', 'true')
  await user.click(toggle())
  expect(screen.getByPlaceholderText('pw')).toHaveAttribute('type', 'password')
  expect(toggle()).toHaveAttribute('aria-pressed', 'false')
})

test('form 안에서 토글해도 제출되지 않는다', async () => {
  const user = userEvent.setup()
  const onSubmit = jest.fn((e: React.FormEvent) => e.preventDefault())
  render(
    <form onSubmit={onSubmit}>
      <PasswordInput />
    </form>
  )
  await user.click(toggle())
  expect(onSubmit).not.toHaveBeenCalled()
})

test('ref 가 input 에 전달된다', () => {
  const ref = createRef<HTMLInputElement>()
  render(<PasswordInput ref={ref} />)
  expect(ref.current).toBeInstanceOf(HTMLInputElement)
})

test('disabled 면 버튼도 disabled', () => {
  render(<PasswordInput disabled />)
  expect(toggle()).toBeDisabled()
})

const schema = z.object({ password: z.string().min(8, '8자 이상') })

function Harness() {
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { password: '' },
  })
  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(() => {})}>
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>비밀번호</FormLabel>
              <FormControl>
                <PasswordInput {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <button type="submit">제출</button>
      </form>
    </Form>
  )
}

test('Form 안에서 라벨 연결·검증 실패 시 aria-invalid 와 포커스', async () => {
  const user = userEvent.setup()
  render(<Harness />)
  const input = screen.getByLabelText('비밀번호')
  expect(input.tagName).toBe('INPUT')
  await user.click(screen.getByRole('button', { name: '제출' }))
  expect(await screen.findByText('8자 이상')).toBeInTheDocument()
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(document.activeElement).toBe(input)
})
