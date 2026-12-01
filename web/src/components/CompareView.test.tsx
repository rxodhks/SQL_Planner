import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Comparison } from '../api'
import CompareView from './CompareView'

const base: Comparison = {
  columns: ['ID', 'CITY'],
  otherColumns: ['ID', 'CITY'],
  baseRows: 1000,
  otherRows: 998,
  same: 997,
  differentGroups: 3,
  rows: [
    { values: [3, 'Seoul'], base: 1, other: 0 },
    { values: [7, null], base: 2, other: 0 },
    { values: [9, 'Busan'], base: 0, other: 1 },
  ],
  truncated: false,
  elapsedMs: 15,
}
const view = () => screen.getByRole('region', { name: '결과 비교' })

describe('CompareView', () => {
  it('같은 행과 한쪽에만 있는 행 수를 DB가 센 그대로 요약한다', () => {
    render(<CompareView comparison={base} baseTitle="쿼리 1" otherTitle="쿼리 2" />)
    const text = view().textContent ?? ''
    expect(text).toContain('두 결과가 다릅니다')
    expect(text).toContain('기준(쿼리 1) 1,000행 · 비교(쿼리 2) 998행 · 같은 행 997행')
    expect(text).toContain('기준에만 3행')
    expect(text).toContain('비교에만 1행')
    expect(text).toContain('DB가 전체 행으로 비교했습니다(행 순서는 보지 않음) · 15ms')
  })

  it('다른 행을 표로, 기준·비교에 각각 몇 번 있는지와 함께', () => {
    render(<CompareView comparison={base} baseTitle="쿼리 1" otherTitle="쿼리 2" />)
    const table = within(view()).getByRole('table', { name: '다른 행' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['ID', 'CITY', '기준', '비교'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['3', 'Seoul', '1', '0'],
      ['7', 'NULL', '2', '0'],
      ['9', 'Busan', '0', '1'],
    ])
    expect(rows.map((r) => r.className)).toEqual(['only-base', 'only-base', 'only-other'])
  })

  it('양쪽에 있지만 개수가 다르면 그렇게 표시한다', () => {
    render(<CompareView comparison={{ ...base, rows: [{ values: [1, 'x'], base: 2, other: 1 }] }} baseTitle="쿼리 1" otherTitle="쿼리 2" />)
    expect(within(view()).getAllByRole('row')[1].className).toBe('count-differs')
  })

  it('같으면 같다고 하고 표를 보이지 않는다', () => {
    render(<CompareView comparison={{ ...base, otherRows: 1000, same: 1000, differentGroups: 0, rows: [] }} baseTitle="쿼리 1" otherTitle="쿼리 2" />)
    expect(view().textContent).toContain('두 결과가 같습니다')
    expect(within(view()).queryByRole('table')).toBeNull()
  })

  it('다른 행이 많으면 앞쪽만 보여 준다고, 컬럼 이름이 다르면 순서로 맞췄다고 알린다', () => {
    render(
      <CompareView
        comparison={{ ...base, differentGroups: 1234, truncated: true, otherColumns: ['N', 'CITY'] }}
        baseTitle="쿼리 1"
        otherTitle="쿼리 2"
      />,
    )
    const text = view().textContent ?? ''
    expect(text).toContain('다른 행 1,234가지 중 앞쪽 3가지만 보여 줍니다')
    expect(text).toContain('컬럼 이름이 다릅니다(ID → N). 이름이 아니라 순서로 맞춰 비교했습니다')
  })
})
