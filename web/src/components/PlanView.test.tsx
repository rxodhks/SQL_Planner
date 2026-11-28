import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Plan } from '../api'
import PlanView from './PlanView'

const oracle: Plan = {
  source: "DBMS_XPLAN.DISPLAY_CURSOR(sql_id, child, 'ALLSTATS LAST +COST +PREDICATE')",
  columns: ['Starts', 'E-Rows', 'A-Rows', 'A-Time(µs)', 'Cost'],
  nodes: [
    { id: 0, parent: null, depth: 0, operation: 'SELECT STATEMENT', object: null, predicates: [], values: { Starts: 1, 'E-Rows': null, 'A-Rows': 2, 'A-Time(µs)': 120, Cost: 4 } },
    { id: 1, parent: 0, depth: 1, operation: 'HASH JOIN', object: null, predicates: ['access("O"."CID"="C"."CID")'], values: { Starts: 1, 'E-Rows': 3, 'A-Rows': 2, 'A-Time(µs)': 110, Cost: 4 } },
    { id: 2, parent: 1, depth: 2, operation: 'TABLE ACCESS FULL', object: 'ORDERS', predicates: ['filter("O"."AMT">10)'], values: { Starts: 1, 'E-Rows': 3, 'A-Rows': 3, 'A-Time(µs)': 40, Cost: 2 } },
  ],
  text: 'SQL_ID  abc, child number 0\n| Id | Operation | Name | Starts | E-Rows | A-Rows |',
  rolledBack: false,
  notes: [],
}

describe('PlanView', () => {
  it('DB가 준 단계·이름·값을 그대로, 나무 순서로 보여 준다(값을 바꾸거나 더하지 않는다)', () => {
    render(<PlanView plan={oracle} sql="SELECT …" />)
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['Id', 'Operation', 'Name', 'Starts', 'E-Rows', 'A-Rows', 'A-Time(µs)', 'Cost'])
    // 머리글의 뜻은 마우스를 올리면 한국어로
    expect(screen.getByRole('columnheader', { name: 'A-Rows' }).getAttribute('title')).toBe('실제로 나온 행 수')
    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[2]).getAllByRole('cell').map((c) => c.textContent)).toEqual([
      '2',
      'TABLE ACCESS FULLfilter("O"."AMT">10)',
      'ORDERS',
      '1',
      '3',
      '3',
      '40',
      '2',
    ])
    // 비어 있는 값은 비워 둔다
    expect(within(rows[0]).getAllByRole('cell')[4].textContent).toBe('')
    expect((rows[2].querySelector('.plan-op') as HTMLElement).style.paddingLeft).toBe('32px')
  })

  it('어떻게 얻은 계획인지 밝히고, DB가 준 원문도 펼쳐 볼 수 있다', () => {
    render(<PlanView plan={oracle} sql="SELECT …" />)
    const summary = screen.getByRole('status').textContent
    expect(summary).toContain('문장을 실제로 실행해 DB가 쓴 실행 계획입니다')
    expect(summary).toContain("DBMS_XPLAN.DISPLAY_CURSOR(sql_id, child, 'ALLSTATS LAST +COST +PREDICATE')")
    expect(screen.getByText('DB가 준 원문').closest('details')?.textContent).toContain('SQL_ID  abc, child number 0')
    // 우리 해석(가장 무거운 단계, 인덱스 권유 등)은 덧붙이지 않는다
    expect(screen.queryByText(/가장 무거운 단계|인덱스가 있으면/)).toBeNull()
  })

  it('표로 주지 않는 DB(H2)는 원문을 바로 보여 주고, 되돌린 문장과 덧붙일 사실을 알린다', () => {
    const h2: Plan = {
      source: 'EXPLAIN ANALYZE',
      columns: [],
      nodes: [],
      text: 'DELETE FROM "PUBLIC"."O"\n    /* PUBLIC.PRIMARY_KEY_4: ID = 1 */\n    /* scanCount: 2 */',
      rolledBack: true,
      notes: ['시퀀스 번호(NEXTVAL)는 되돌려지지 않아 다음 번호로 넘어갔습니다'],
    }
    render(<PlanView plan={h2} sql="DELETE FROM o WHERE id = 1" />)
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByText(/scanCount: 2/).tagName).toBe('PRE')
    const summary = screen.getByRole('status').textContent
    expect(summary).toContain('데이터를 바꾸는 문장이라 실행한 뒤 되돌렸습니다')
    expect(summary).toContain('시퀀스 번호(NEXTVAL)는 되돌려지지 않아 다음 번호로 넘어갔습니다')
  })
})
