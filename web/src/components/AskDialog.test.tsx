import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import AskDialog from './AskDialog'

describe('AskDialog', () => {
  it('기본값을 채워 두고, 숨김 칸은 입력이 보이지 않는다', () => {
    render(
      <AskDialog
        title="ACCEPT 입력"
        note="부서 번호를 입력하세요"
        fields={[
          { label: 'dept', initial: '10' },
          { label: 'pw', hidden: true },
        ]}
        onAnswer={() => {}}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: 'ACCEPT 입력' })
    expect(dialog.textContent).toContain('부서 번호를 입력하세요')
    expect(within(dialog).getByLabelText('dept')).toHaveValue('10')
    expect(within(dialog).getByLabelText('pw')).toHaveAttribute('type', 'password')
  })

  it('값 검사에 걸리면 이유를 보이고 닫지 않는다(SQL*Plus처럼 다시 묻는다)', async () => {
    const onAnswer = vi.fn()
    const check = (v: string) => (v.trim() !== '' && !Number.isNaN(Number(v)) ? null : `"${v}"은(는) 올바른 숫자가 아닙니다`)
    render(<AskDialog title="ACCEPT 입력" note="" fields={[{ label: 'n', check }]} onAnswer={onAnswer} />)
    await userEvent.keyboard('abc{Enter}')
    expect(onAnswer).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toBe('"abc"은(는) 올바른 숫자가 아닙니다')
    await userEvent.clear(screen.getByLabelText('n'))
    await userEvent.keyboard('12{Enter}')
    expect(onAnswer).toHaveBeenCalledWith(['12'])
  })
})
