import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { JoinSample, TableInfo, TableSample } from '../api'
import ChangeCanvas from './ChangeCanvas'
import type { JoinKind, JoinShape, QueryShape, Slot } from './queryShape'
import type { Load, Samples } from './useSamples'

const t = (name: string, ...cols: string[]): TableInfo => ({ name, columns: cols.map((c) => ({ name: c, type: 'VARCHAR' })) })
const ORDERS = t('ORDERS', 'ORDER_ID', 'CUSTOMER_ID')
const CUSTOMERS = t('CUSTOMERS', 'CUSTOMER_ID', 'NAME')

const ready = <T,>(data: T): Load<T> => ({ status: 'ready', data })
const idle = { status: 'idle' } as const
const ordersSample: TableSample = {
  table: 'ORDERS',
  columns: ['ORDER_ID', 'CUSTOMER_ID'],
  rows: [[1001, 'C01'], [1002, 'C02'], [1003, 'C99']],
}
const customersSample: TableSample = {
  table: 'CUSTOMERS',
  columns: ['CUSTOMER_ID', 'NAME'],
  rows: [['C01', '김하늘'], ['C02', '이도윤'], ['C03', '박서연']],
}
const joinSample: JoinSample = {
  left: { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'] },
  right: { table: 'CUSTOMERS', columns: ['CUSTOMER_ID', 'NAME'] },
  matched: [
    { left: [1001, 'C01'], right: ['C01', '김하늘'] },
    { left: [1002, 'C02'], right: ['C02', '이도윤'] },
  ],
  leftOnly: [[1003, 'C99']],
  rightOnly: [['C03', '박서연']],
}

const table = (tbl: TableInfo, alias: string | null = null): Slot => ({ kind: 'table', table: tbl, alias })
const select = (base: Slot, join: JoinShape | null = null, note: string | null = null): QueryShape => ({
  state: 'select',
  base,
  join,
  note,
})
const joined = (kind: JoinKind): QueryShape =>
  select(table(ORDERS, 'o'), { kind, table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null })

const none: Samples = { base: idle, right: idle, join: idle }
const all: Samples = { base: ready(ordersSample), right: ready(customersSample), join: ready(joinSample) }

const show = (shape: QueryShape, samples: Samples = none, connected = true) =>
  render(<ChangeCanvas shape={shape} samples={samples} connected={connected} />)

const rowsOf = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('row').slice(1)
const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent)

describe('ChangeCanvas 안내', () => {
  it('연결 전', () => {
    show({ state: 'empty' }, none, false)
    expect(screen.getByText(/연결하면/)).toBeInTheDocument()
  })

  it('테이블 목록을 받기 전', () => {
    render(<ChangeCanvas shape={select({ kind: 'unknown', text: 'orders' })} samples={none} connected tablesLoading />)
    expect(screen.getByText('테이블 목록을 불러오는 중입니다')).toBeInTheDocument()
    expect(screen.queryByText('테이블 목록에 없는 이름')).not.toBeInTheDocument()
  })

  it('FROM 전', () => {
    show({ state: 'empty' })
    expect(screen.getByText('FROM 뒤에 테이블 이름을 쓰면 여기에 나타납니다')).toBeInTheDocument()
  })

  it('SELECT가 아닌 문장', () => {
    show({ state: 'other', keyword: 'INSERT' })
    expect(screen.getByText(/INSERT 문장은 실행 버튼을 눌러야 반영됩니다/)).toBeInTheDocument()
  })

  it('아직 시각화하지 않는 부분', () => {
    show(select(table(ORDERS), null, 'WHERE 부분은 아직 시각화하지 않습니다'), { ...none, base: ready(ordersSample) })
    expect(screen.getByText('WHERE 부분은 아직 시각화하지 않습니다')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'ORDERS 대표 행' })).toBeInTheDocument()
  })
})

describe('ChangeCanvas 입력 순서대로', () => {
  it('FROM orders → 기준 테이블과 대표 행', () => {
    show(select(table(ORDERS)), { ...none, base: ready(ordersSample) })
    expect(rowsOf('ORDERS 대표 행').map(cells)).toEqual([
      ['1001', 'C01'],
      ['1002', 'C02'],
      ['1003', 'C99'],
    ])
  })

  it('값을 받기 전에는 컬럼 이름으로 테이블이 먼저 나타난다', () => {
    show(select(table(ORDERS)), { ...none, base: { status: 'loading' } })
    const tbl = screen.getByRole('table', { name: 'ORDERS 대표 행' })
    expect(within(tbl).getByRole('columnheader', { name: 'CUSTOMER_ID' })).toBeInTheDocument()
    expect(tbl).toHaveAttribute('aria-busy', 'true')
  })

  it('목록에 없는 테이블은 미리 볼 수 없다고 알린다', () => {
    show(select({ kind: 'unknown', text: 'dual' }))
    expect(screen.getByText('dual')).toBeInTheDocument()
    expect(screen.getByText('테이블 목록에 없는 이름')).toBeInTheDocument()
  })

  it('이름을 치는 중이면 자리만', () => {
    show(select({ kind: 'typing', text: 'ord' }))
    expect(screen.getByText('ord')).toBeInTheDocument()
    expect(screen.getByText('테이블 이름 입력 중')).toBeInTheDocument()
  })

  it('LEFT JOIN만 쓰면 조인할 테이블 자리가 열린다', () => {
    show(select(table(ORDERS, 'o'), { kind: 'LEFT', table: { kind: 'waiting' }, on: null, issue: null }), { ...none, base: ready(ordersSample) })
    expect(screen.getByText('조인할 테이블 입력 대기')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'ORDERS 대표 행' })).toBeInTheDocument()
  })

  it('ON 조건을 기다릴 때 무엇을 쓰면 되는지와 예를 보여 준다', () => {
    render(
      <ChangeCanvas
        shape={select(table(ORDERS, 'o'), { kind: 'LEFT', table: table(CUSTOMERS, 'c'), on: null, issue: null })}
        samples={{ ...none, base: ready(ordersSample), right: ready(customersSample) }}
        connected
        onExample="ON o.CUSTOMER_ID = c.CUSTOMER_ID"
      />,
    )
    expect(screen.getByText(/두 테이블에서 같은 값을 가진 컬럼끼리 =로 이어 주세요/)).toBeInTheDocument()
    expect(screen.getByText('ON o.CUSTOMER_ID = c.CUSTOMER_ID')).toBeInTheDocument()
  })

  it('조건 이름이 맞지 않으면 이유를 보여 준다', () => {
    show(
      select(table(ORDERS, 'o'), {
        kind: 'LEFT',
        table: table(CUSTOMERS, 'c'),
        on: null,
        issue: 'orders에는 별칭 o를 붙였으므로 o.CUSTOMER_ID로 써야 합니다',
      }),
      { ...none, base: ready(ordersSample), right: ready(customersSample) },
    )
    expect(screen.getByText('orders에는 별칭 o를 붙였으므로 o.CUSTOMER_ID로 써야 합니다')).toBeInTheDocument()
  })

  it('조인 테이블이 들어오면 ON 조건을 기다린다', () => {
    show(select(table(ORDERS, 'o'), { kind: 'LEFT', table: table(CUSTOMERS, 'c'), on: null, issue: null }), {
      ...none,
      base: ready(ordersSample),
      right: ready(customersSample),
    })
    expect(screen.getByRole('table', { name: 'CUSTOMERS 대표 행' })).toBeInTheDocument()
    expect(screen.getByText('ON 조건 입력 대기')).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /합쳐진 테이블/ })).not.toBeInTheDocument()
  })

  it('조건이 완성됐지만 짝을 아직 모르면 준비 중', () => {
    show(joined('LEFT'), { ...all, join: { status: 'loading' } })
    expect(screen.getByText('짝을 찾는 중')).toBeInTheDocument()
  })
})

describe('ChangeCanvas 조인 결과', () => {
  it('LEFT JOIN: 짝은 실선, 짝 없는 행은 NULL 행으로 점선, 합쳐진 테이블', () => {
    const { container } = show(joined('LEFT'), all)
    expect(container.querySelectorAll('[data-link="match"]')).toHaveLength(2)
    expect(container.querySelectorAll('[data-link="null"]')).toHaveLength(1)
    const right = rowsOf('CUSTOMERS 대표 행').map(cells)
    expect(right[right.length - 1]).toEqual(['NULL', 'NULL'])
    expect(rowsOf('합쳐진 테이블 LEFT JOIN 결과').map(cells)).toEqual([
      ['1001', 'C01', 'C01', '김하늘'],
      ['1002', 'C02', 'C02', '이도윤'],
      ['1003', 'C99', 'NULL', 'NULL'],
    ])
    expect(screen.getByRole('img', { name: '짝 2개는 실선, 짝 없는 1개는 NULL 행으로 점선' })).toBeInTheDocument()
  })

  it('점선은 길이를 1로 바꾸지 않아 점선 간격이 그대로 보인다', () => {
    const { container } = show(joined('LEFT'), all)
    const dashed = container.querySelector('[data-link="null"]')!
    expect(dashed.getAttribute('pathLength')).toBeNull()
    expect(dashed).toHaveClass('link-null')
  })

  it('INNER JOIN으로 바꾸면 NULL 행이 사라지고 짝만 남는다', () => {
    const { container } = show(joined('INNER'), all)
    expect(container.querySelectorAll('[data-link="null"]')).toHaveLength(0)
    expect(rowsOf('CUSTOMERS 대표 행').map(cells).some((r) => r[0] === 'NULL')).toBe(false)
    expect(rowsOf('합쳐진 테이블 INNER JOIN 결과')).toHaveLength(2)
  })

  it('RIGHT JOIN이면 왼쪽에 NULL 행이 생긴다', () => {
    const { container } = show(joined('RIGHT'), all)
    const left = rowsOf('ORDERS 대표 행').map(cells)
    expect(left[left.length - 1]).toEqual(['NULL', 'NULL'])
    expect(container.querySelectorAll('[data-link="null"]')).toHaveLength(1)
    expect(rowsOf('합쳐진 테이블 RIGHT JOIN 결과').map(cells)).toContainEqual(['NULL', 'NULL', 'C03', '박서연'])
  })

  it('FULL JOIN이면 양쪽 모두', () => {
    show(joined('FULL'), all)
    expect(rowsOf('합쳐진 테이블 FULL JOIN 결과')).toHaveLength(4)
  })

  it('DB가 조건을 거부하면 이유를 보여 주고 테이블은 유지한다', () => {
    show(joined('LEFT'), { ...all, join: { status: 'error', error: 'Data conversion error' } })
    expect(screen.getByText(/Data conversion error/)).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'ORDERS 대표 행' })).toBeInTheDocument()
  })
})
