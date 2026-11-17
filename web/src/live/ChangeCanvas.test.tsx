import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { JoinSample, TableInfo, TableSample } from '../api'
import ChangeCanvas from './ChangeCanvas'
import type { JoinKind, JoinShape, QueryShape, Slot, WhereShape } from './queryShape'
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
const select = (base: Slot, join: JoinShape | null = null, note: string | null = null, where: WhereShape | null = null): QueryShape => ({
  state: 'select',
  base,
  join,
  where,
  note,
})
const joined = (kind: JoinKind): QueryShape =>
  select(table(ORDERS, 'o'), { kind, table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null })

const none: Samples = { base: idle, right: idle, join: idle, filtered: idle }
const all: Samples = { base: ready(ordersSample), right: ready(customersSample), join: ready(joinSample), filtered: idle }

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

describe('ChangeCanvas WHERE', () => {
  const w = (text: string, complete = true, extra: Partial<WhereShape> = {}): WhereShape => ({
    text,
    complete,
    blocked: null,
    baseCall: 'o',
    joinCall: null,
    ...extra,
  })
  const filtered = (keep: boolean[]): Load<TableSample> => ready({ ...ordersSample, keep })
  const withFilter = (f: Samples['filtered']): Samples => ({ ...none, base: ready(ordersSample), filtered: f })

  it('WHERE만 쓰면 걸러질 준비를 하고 무엇을 쓰면 되는지 보여 준다', () => {
    const { container } = show(select(table(ORDERS, 'o'), null, null, w('', false)), withFilter(idle))
    expect(screen.getByText('WHERE 조건 입력 대기')).toBeInTheDocument()
    expect(screen.getByText(/조건에 맞는 행만 남습니다/)).toBeInTheDocument()
    expect(screen.getByText('WHERE o.ORDER_ID >= 1002')).toBeInTheDocument()
    expect(container.querySelector('.live-table.awaiting')).not.toBeNull()
  })

  it('판정을 기다리는 동안', () => {
    show(select(table(ORDERS, 'o'), null, null, w('o.ORDER_ID > 1001')), withFilter({ status: 'loading' }))
    expect(screen.getByText('조건에 맞는 행을 고르는 중')).toBeInTheDocument()
    expect(rowsOf('ORDERS 대표 행')).toHaveLength(3)
  })

  it('조건에 맞지 않는 행이 빠진다', () => {
    show(select(table(ORDERS, 'o'), null, null, w('o.ORDER_ID > 1001')), withFilter(filtered([false, true, true])))
    expect(rowsOf('ORDERS 대표 행').map(cells)).toEqual([
      ['1002', 'C02'],
      ['1003', 'C99'],
    ])
    expect(screen.getByText('대표 행 3개 중 1개가 조건에 맞지 않아 빠졌습니다')).toBeInTheDocument()
  })

  it('모두 빠지면 비어 보이지 않게 알린다', () => {
    show(select(table(ORDERS, 'o'), null, null, w('o.ORDER_ID > 9999')), withFilter(filtered([false, false, false])))
    expect(screen.getByRole('table', { name: 'ORDERS 대표 행' })).toBeInTheDocument()
    expect(screen.getByText('대표 행 중 조건에 맞는 행이 없습니다')).toBeInTheDocument()
  })

  it('모두 맞으면 그렇게 알린다', () => {
    show(select(table(ORDERS, 'o'), null, null, w('o.ORDER_ID > 0')), withFilter(filtered([true, true, true])))
    expect(screen.getByText('대표 행 3개가 모두 조건에 맞습니다')).toBeInTheDocument()
  })

  it('DB가 조건을 받아들이지 않으면 걸러지기 전 행을 두고 이유를 보여 준다', () => {
    show(select(table(ORDERS, 'o'), null, null, w('o.ORDER_ID > x')), withFilter({ status: 'error', error: 'Column "X" not found' }))
    expect(screen.getByText('WHERE 조건을 아직 확인할 수 없습니다: Column "X" not found')).toBeInTheDocument()
    expect(rowsOf('ORDERS 대표 행')).toHaveLength(3)
  })

  it('입력 중에 실행하지 않는 조건은 안내만', () => {
    show(select(table(ORDERS, 'o'), null, null, w('seq.NEXTVAL > 0', true, { blocked: 'NEXTVAL' })), withFilter(idle))
    expect(screen.getByText('데이터를 바꿀 수 있는 조건(NEXTVAL)은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요')).toBeInTheDocument()
  })

  it('JOIN의 ON이 아직이면 WHERE보다 ON이 먼저', () => {
    show(
      select(table(ORDERS, 'o'), { kind: 'LEFT', table: table(CUSTOMERS, 'c'), on: null, issue: null }, null, w("c.NAME = 'a'")),
      { ...withFilter(idle), right: ready(customersSample) },
    )
    expect(screen.getByText('ON 조건을 먼저 완성하면 WHERE를 반영합니다')).toBeInTheDocument()
  })

  it('JOIN 뒤 WHERE: 합쳐진 테이블에서 조건에 맞지 않는 행이 빠지고 그 짝의 선이 흐려진다', () => {
    const judged: JoinSample = {
      ...joinSample,
      matched: [
        { ...joinSample.matched[0], keep: true },
        { ...joinSample.matched[1], keep: false },
      ],
      leftOnlyKeep: [false],
      rightOnlyKeep: [false],
    }
    const { container } = show(
      { ...joined('LEFT'), where: w("c.NAME = '김하늘'", true, { joinCall: 'c' }) } as QueryShape,
      { ...all, filtered: ready(judged) },
    )
    expect(rowsOf('합쳐진 테이블 LEFT JOIN 결과').map(cells)).toEqual([['1001', 'C01', 'C01', '김하늘']])
    expect(container.querySelectorAll('[data-link][data-dropped="true"]')).toHaveLength(2)
    expect(screen.getByText('대표 행 3개 중 2개가 조건에 맞지 않아 빠졌습니다')).toBeInTheDocument()
  })
})
