import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import SubstitutionDialog from './SubstitutionDialog'

const asks = [
  { name: '숫자입력', sticky: false, nth: 1 },
  { name: '숫자입력', sticky: false, nth: 2 },
  { name: 'dept', sticky: true, nth: 1 },
]

describe('SubstitutionDialog', () => {
  it('물을 값마다 칸을 보여 주고, 같은 이름은 몇 번째인지, &&는 이후에도 쓴다고 알린다', () => {
    render(<SubstitutionDialog asks={asks} onAnswer={() => {}} />)
    const dialog = screen.getByRole('dialog', { name: '치환 변수 입력' })
    expect(within(dialog).getAllByRole('textbox').map((t) => t.getAttribute('aria-label'))).toEqual([
      '숫자입력 (1번째)',
      '숫자입력 (2번째)',
      'dept',
    ])
    expect(dialog.textContent).toContain('&&dept: 이번 실행 뒤에도 이 값을 씁니다')
    expect(within(dialog).getAllByRole('textbox')[0]).toHaveFocus()
  })

  it('입력하고 Enter로 다음 칸, 마지막 칸에서 Enter면 실행', async () => {
    const onAnswer = vi.fn()
    render(<SubstitutionDialog asks={asks} onAnswer={onAnswer} />)
    await userEvent.keyboard('3{Enter}5{Enter}10{Enter}')
    expect(onAnswer).toHaveBeenCalledWith(['3', '5', '10'])
  })

  it('확인 버튼, 취소(Esc)는 null', async () => {
    const onAnswer = vi.fn()
    render(<SubstitutionDialog asks={asks.slice(0, 1)} onAnswer={onAnswer} />)
    await userEvent.keyboard('7')
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(onAnswer).toHaveBeenLastCalledWith(['7'])
    await userEvent.keyboard('{Escape}')
    expect(onAnswer).toHaveBeenLastCalledWith(null)
  })
})
