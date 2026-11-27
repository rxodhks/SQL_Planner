import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Diagnosis } from '../api'
import { EmptyDiagnosis } from './EmptyDiagnosis'

const steps = [
  { label: 'ORDERS', rows: 5 },
  { label: 'INNER JOIN CUSTOMERS', rows: 4 },
]
const ready = (data: Diagnosis) => ({ status: 'ready' as const, data })
const text = () => screen.getByRole('region', { name: '왜 0행인가요?' }).textContent ?? ''

describe('EmptyDiagnosis', () => {
  it('단계마다 남은 행 수, 처음 0이 된 조건을 짚고 대소문자·공백만 다른 실제 값을 알려 준다', () => {
    render(
      <EmptyDiagnosis
        load={ready({
          steps,
          conditions: [
            { text: 'o.amount >= 100', after: 3, alone: 3 },
            { text: "o.status = 'Y'", after: 0, alone: 0 },
          ],
          hint: { condition: 1, column: 'o.status', value: 'Y', near: [{ value: 'y', rows: 2 }, { value: ' y ', rows: 1 }], common: [] },
        })}
      />,
    )
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['ORDERS5행', 'INNER JOIN CUSTOMERS4행', 'WHERE o.amount >= 1003행', "AND o.status = 'Y'0행 ← 여기서 모두 빠짐"])
    expect(screen.getAllByRole('listitem')[3].className).toContain('culprit')
    expect(text()).toContain('이 조건 하나만 걸어도 0행입니다')
    expect(text()).toContain("o.status에 'Y'는 없지만, 대소문자·앞뒤 공백만 다른 값이 있습니다: 'y' 2행, ' y ' 1행")
  })

  it('비슷한 값이 없으면 자주 나오는 값, 앞 조건과 겹쳐서 0이면 그렇게 알려 준다', () => {
    const { unmount } = render(
      <EmptyDiagnosis
        load={ready({
          steps: [{ label: 'CUSTOMERS', rows: 3 }],
          conditions: [{ text: "city = 'Daegu'", after: 0, alone: 0 }],
          hint: { condition: 0, column: 'city', value: 'Daegu', near: [], common: [{ value: 'Seoul', rows: 2 }, { value: null, rows: 1 }] },
        })}
      />,
    )
    expect(text()).toContain("city에 'Daegu'는 없습니다. 자주 나오는 값: 'Seoul' 2행, NULL 1행")
    unmount()
    render(
      <EmptyDiagnosis
        load={ready({
          steps,
          conditions: [
            { text: 'a = 1', after: 2, alone: 2 },
            { text: 'b = 2', after: 0, alone: 3 },
          ],
          hint: { condition: 1, column: 'b', value: '2', near: [], common: [{ value: 2, rows: 3 }] },
        })}
      />,
    )
    expect(text()).toContain('이 조건만 걸면 3행이지만, 앞 조건들과 함께 걸면 남는 행이 없습니다')
    // 값은 있으니 "없습니다" 힌트는 보이지 않는다
    expect(text()).not.toContain('없습니다.')
  })

  it('JOIN에서 0행, 테이블이 비었을 때, WHERE 뒤에서 0행일 때', () => {
    const { unmount } = render(<EmptyDiagnosis load={ready({ steps: [steps[0], { label: 'INNER JOIN CUSTOMERS', rows: 0 }], conditions: [], hint: null })} />)
    expect(text()).toContain('INNER JOIN CUSTOMERS에서 짝이 맞는 행이 없어 0행이 됩니다. ON 조건의 두 컬럼 값이 실제로 같은지 확인하세요')
    unmount()
    const r2 = render(<EmptyDiagnosis load={ready({ steps: [{ label: 'ORDERS', rows: 0 }], conditions: [], hint: null })} />)
    expect(text()).toContain('ORDERS 테이블에 행이 없습니다')
    r2.unmount()
    render(<EmptyDiagnosis load={ready({ steps, conditions: [{ text: 'a = 1', after: 2, alone: 2 }], hint: null })} />)
    expect(text()).toContain('WHERE까지는 2행이 남습니다. 그 뒤 단계(GROUP BY·HAVING·FETCH 등)에서 0행이 됩니다')
  })

  it('찾는 중과 실패', () => {
    const { unmount } = render(<EmptyDiagnosis load={{ status: 'loading' }} />)
    expect(text()).toContain('어디서 행이 빠졌는지 찾는 중')
    unmount()
    render(<EmptyDiagnosis load={{ status: 'error', error: '시간 초과' }} />)
    expect(text()).toContain('어디서 행이 빠졌는지 찾지 못했습니다: 시간 초과')
  })
})
