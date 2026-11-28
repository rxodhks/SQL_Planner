import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Plan } from '../api'
import PlanView from './PlanView'

const oracle: Plan = {
  costs: true,
  estimates: true,
  text: null,
  nodes: [
    { id: 0, parent: null, depth: 0, operation: 'SELECT STATEMENT', object: null, detail: null, rows: 4, cost: 10, access: null },
    { id: 1, parent: 0, depth: 1, operation: 'HASH JOIN', object: null, detail: '찾는 조건: "O"."CID"="C"."CID"', rows: 4, cost: 10, access: null },
    { id: 2, parent: 1, depth: 2, operation: 'TABLE ACCESS FULL', object: 'ORDERS', detail: '거르는 조건: "O"."AMT">10', rows: 4000, cost: 7, access: 'FULL' },
    { id: 3, parent: 1, depth: 2, operation: 'INDEX UNIQUE SCAN', object: 'PK_CUSTOMERS', detail: null, rows: 1, cost: 1, access: 'INDEX' },
  ],
}

describe('PlanView', () => {
  it('단계를 나무 순서로, 읽는 방법·예상 행·비용과 함께 보여 준다', () => {
    render(<PlanView plan={oracle} sql="SELECT …" />)
    const rows = screen.getAllByRole('row').slice(1)
    expect(rows).toHaveLength(4)
    const third = within(rows[2])
    expect(third.getByText('TABLE ACCESS FULL')).toBeInTheDocument()
    expect(third.getByText('ORDERS')).toBeInTheDocument()
    expect(third.getByText('전체 읽기')).toBeInTheDocument()
    expect(third.getByText('4,000')).toBeInTheDocument()
    expect(third.getByText('거르는 조건: "O"."AMT">10')).toBeInTheDocument()
    expect(within(rows[3]).getByText('인덱스')).toBeInTheDocument()
    // 깊이만큼 들여 쓴다
    expect((rows[2].querySelector('.plan-op') as HTMLElement).style.paddingLeft).toBe('32px')
    expect(screen.getByRole('columnheader', { name: '비용' })).toBeInTheDocument()
  })

  it('요약: 전체 읽기·인덱스 수, 가장 무거운 단계(자기 몫 비용 = 비용 - 아래 단계 비용)', () => {
    render(<PlanView plan={oracle} sql="SELECT …" />)
    const summary = screen.getByRole('status').textContent
    expect(summary).toContain('전체 비용 10')
    expect(summary).toContain('테이블 전체 읽기 1곳 · 인덱스 1곳')
    // HASH JOIN 자기 몫 10-7-1=2, ORDERS 7 → 가장 무거운 단계는 ORDERS(70%)
    expect(summary).toContain('가장 무거운 단계: TABLE ACCESS FULL ORDERS (비용 7, 70%)')
    // 행이 많은 표를 전체 읽은 뒤 조건으로 거르면 알려 준다
    expect(screen.getByText(/ORDERS 테이블을 전체 읽으며 조건으로 거릅니다/)).toBeInTheDocument()
  })

  it('H2는 비용·예상 행 수가 없다고 알리고 원문을 펼쳐 볼 수 있다', () => {
    const h2: Plan = {
      costs: false,
      estimates: false,
      text: 'SELECT\n  *\nFROM "PUBLIC"."O"\n    /* PUBLIC.O.tableScan */',
      nodes: [
        { id: 0, parent: null, depth: 0, operation: 'SELECT', object: null, detail: null, rows: null, cost: null, access: null },
        { id: 1, parent: 0, depth: 1, operation: '테이블 전체 읽기', object: 'O', detail: null, rows: null, cost: null, access: 'FULL' },
      ],
    }
    render(<PlanView plan={h2} sql="SELECT * FROM o" />)
    expect(screen.getByRole('status').textContent).toContain('이 DB는 비용과 예상 행 수를 알려 주지 않습니다')
    expect(screen.queryByRole('columnheader', { name: '비용' })).toBeNull()
    expect(screen.queryByRole('columnheader', { name: '예상 행' })).toBeNull()
    expect(screen.getByText('DB가 준 원문').closest('details')?.textContent).toContain('PUBLIC.O.tableScan')
  })
})
