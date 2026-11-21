import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { DmlPreview, GroupSample, JoinSample, TableInfo, TableSample } from '../api'
import ChangeCanvas from './ChangeCanvas'
import type { DmlShape, GroupShape, JoinKind, JoinShape, OrderShape, Picked, QueryShape, Slot, WhereShape } from './queryShape'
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
const select = (
  base: Slot,
  join: JoinShape | null = null,
  note: string | null = null,
  where: WhereShape | null = null,
  more: { order?: OrderShape | null; picked?: Picked | null; group?: GroupShape | null } = {},
): QueryShape => ({
  state: 'select',
  base,
  join,
  where,
  order: more.order ?? null,
  picked: more.picked ?? null,
  group: more.group ?? null,
  note,
})
const joined = (kind: JoinKind): QueryShape =>
  select(table(ORDERS, 'o'), { kind, table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null })

const none: Samples = { base: idle, right: idle, join: idle, filtered: idle, grouped: idle, preview: idle }
const all: Samples = { base: ready(ordersSample), right: ready(customersSample), join: ready(joinSample), filtered: idle, grouped: idle, preview: idle }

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

describe('ChangeCanvas SELECT 컬럼', () => {
  const headerClass = (table: string, col: string) =>
    within(screen.getByRole('table', { name: table })).getByRole('columnheader', { name: col }).className

  it('고른 컬럼은 강조하고 나머지는 흐린다', () => {
    show(select(table(ORDERS), null, null, null, { picked: { base: ['CUSTOMER_ID'], join: [] } }), { ...none, base: ready(ordersSample) })
    expect(headerClass('ORDERS 대표 행', 'CUSTOMER_ID')).toContain('col-picked')
    expect(headerClass('ORDERS 대표 행', 'ORDER_ID')).toContain('col-dim')
    const first = rowsOf('ORDERS 대표 행')[0]
    expect(within(first).getAllByRole('cell')[0].className).toContain('col-dim')
    expect(within(first).getAllByRole('cell')[1].className).toContain('col-picked')
    expect(screen.getByText('SELECT: 고른 컬럼 1개는 진하게, 나머지는 흐리게 보입니다')).toBeInTheDocument()
  })

  it('*이거나 아직 고르지 않았으면 모두 보통으로', () => {
    for (const picked of [null, { base: 'all', join: 'all' } as Picked]) {
      const { unmount } = show(select(table(ORDERS), null, null, null, { picked }), { ...none, base: ready(ordersSample) })
      expect(headerClass('ORDERS 대표 행', 'ORDER_ID')).not.toMatch(/col-(dim|picked)/)
      unmount()
    }
  })

  it('조인이면 양쪽 테이블과 합쳐진 테이블에 함께 적용된다', () => {
    show({ ...joined('INNER'), picked: { base: ['ORDER_ID'], join: 'all' } } as QueryShape, all)
    expect(headerClass('ORDERS 대표 행', 'CUSTOMER_ID')).toContain('col-dim')
    expect(headerClass('CUSTOMERS 대표 행', 'NAME')).toContain('col-picked')
    const heads = within(screen.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' })).getAllByRole('columnheader')
    expect(heads.map((h) => h.className.match(/col-(dim|picked)/)?.[0])).toEqual(['col-picked', 'col-dim', 'col-picked', 'col-picked'])
  })
})

describe('ChangeCanvas ORDER BY', () => {
  const o = (complete = true, extra: Partial<OrderShape> = {}): OrderShape => ({
    text: 'o.ORDER_ID DESC',
    items: complete ? [{ expr: 'o.ORDER_ID', dir: 'DESC', nulls: null }] : [],
    complete,
    blocked: null,
    issue: null,
    call: 'o',
    joinCall: null,
    ...extra,
  })
  const withOrder = (f: Samples['filtered']): Samples => ({ ...none, base: ready(ordersSample), filtered: f })

  it('DB가 정한 순위대로 행이 자리를 옮긴다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { order: o() }), withOrder(ready({ ...ordersSample, rank: [2, 1, 0] })))
    expect(rowsOf('ORDERS 대표 행').map(cells)).toEqual([
      ['1003', 'C99'],
      ['1002', 'C02'],
      ['1001', 'C01'],
    ])
    expect(screen.getByText('대표 행을 ORDER BY o.ORDER_ID DESC 순서로 놓았습니다')).toBeInTheDocument()
  })

  it('같은 순위는 원래 순서를 지킨다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { order: o() }), withOrder(ready({ ...ordersSample, rank: [1, 0, 1] })))
    expect(rowsOf('ORDERS 대표 행').map((r) => cells(r)[0])).toEqual(['1002', '1001', '1003'])
  })

  it('순위를 모르는 행이 있으면 옮기지 않고 알린다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { order: o() }), withOrder(ready({ ...ordersSample, rank: [1, null, 0] })))
    expect(rowsOf('ORDERS 대표 행').map((r) => cells(r)[0])).toEqual(['1001', '1002', '1003'])
    expect(screen.getByText('이 기준으로는 대표 행의 순서를 정하지 못했습니다')).toBeInTheDocument()
  })

  it('쓰는 중·막힌 단어·잘못된 위치 번호·DB 오류', () => {
    const cases: [OrderShape, Samples['filtered'], string][] = [
      [o(false), idle, 'ORDER BY 기준 입력 대기'],
      [o(true, { blocked: 'NEXTVAL' }), idle, '데이터를 바꿀 수 있는 기준(NEXTVAL)은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요'],
      [o(false, { issue: 'ORDER BY 3: SELECT에 3번째 항목이 없습니다' }), idle, 'ORDER BY 3: SELECT에 3번째 항목이 없습니다'],
      [o(), { status: 'loading' }, '순서를 정하는 중'],
      [o(), { status: 'error', error: 'Column "X" not found' }, 'ORDER BY를 아직 확인할 수 없습니다: Column "X" not found'],
    ]
    for (const [order, f, text] of cases) {
      const { unmount } = show(select(table(ORDERS, 'o'), null, null, null, { order }), withOrder(f))
      expect(screen.getByText(text)).toBeInTheDocument()
      unmount()
    }
  })

  it('WHERE와 함께면 남은 행만 순서대로', () => {
    const where: WhereShape = { text: 'o.ORDER_ID > 1001', complete: true, blocked: null, baseCall: 'o', joinCall: null }
    show(select(table(ORDERS, 'o'), null, null, where, { order: o() }), withOrder(ready({ ...ordersSample, keep: [false, true, true], rank: [2, 1, 0] })))
    expect(rowsOf('ORDERS 대표 행').map((r) => cells(r)[0])).toEqual(['1003', '1002'])
    expect(screen.getByText('대표 행 3개 중 1개가 조건에 맞지 않아 빠졌습니다')).toBeInTheDocument()
  })

  it('조인이면 합쳐진 테이블의 행이 순위대로, 짝 없는 행도 같은 줄에서', () => {
    const ranked: JoinSample = {
      ...joinSample,
      matched: [
        { ...joinSample.matched[0], rank: 1 },
        { ...joinSample.matched[1], rank: 2 },
      ],
      leftOnlyRank: [0],
      rightOnlyRank: [3],
    }
    show({ ...joined('FULL'), order: o() } as QueryShape, { ...all, filtered: ready(ranked) })
    expect(rowsOf('합쳐진 테이블 FULL JOIN 결과').map((r) => cells(r)[0])).toEqual(['1003', '1001', '1002', 'NULL'])
  })
})

describe('ChangeCanvas GROUP BY', () => {
  const g = (extra: Partial<GroupShape> = {}): GroupShape => ({
    keys: ['o.CUSTOMER_ID'],
    aggregates: ['COUNT(*)', 'SUM(o.ORDER_ID)'],
    having: null,
    complete: true,
    blocked: null,
    implicit: false,
    call: 'o',
    joinCall: null,
    ...extra,
  })
  const grouped: GroupSample = {
    left: { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'] },
    right: null,
    keys: ['o.CUSTOMER_ID'],
    aggregates: ['COUNT(*)', 'SUM(o.ORDER_ID)'],
    totalGroups: 5,
    groups: [
      { keys: ['C01'], values: [12, 99], size: 12, keep: null, members: [['1001', 'C01'], ['1004', 'C01']] },
      { keys: ['C02'], values: [3, 7], size: 3, keep: null, members: [['1002', 'C02']] },
    ],
  }
  const withGroup = (f: Samples['grouped']): Samples => ({ ...none, base: ready(ordersSample), grouped: f })

  it('대표 행을 그룹끼리 모아 같은 색으로, 아래에 그룹마다 한 행', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { group: g() }), withGroup(ready(grouped)))
    const members = rowsOf('ORDERS 대표 행')
    expect(members.map(cells)).toEqual([
      ['1001', 'C01'],
      ['1004', 'C01'],
      ['1002', 'C02'],
    ])
    expect(members.map((r) => r.className.match(/grp-\d/)?.[0])).toEqual(['grp-0', 'grp-0', 'grp-1'])
    const result = screen.getByRole('table', { name: '그룹 결과' })
    expect(within(result).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['o.CUSTOMER_ID', 'COUNT(*)', 'SUM(o.ORDER_ID)', '모인 행'])
    const rows = rowsOf('그룹 결과')
    expect(rows.map(cells)).toEqual([
      ['C01', '12', '99', '12행 → 1행'],
      ['C02', '3', '7', '3행 → 1행'],
    ])
    expect(rows.map((r) => r.className.match(/grp-\d/)?.[0])).toEqual(['grp-0', 'grp-1'])
    expect(screen.getByText('GROUP BY: 전체 5개 그룹 중 2개를 보여 줍니다. 그룹 결과는 전체 데이터로 계산한 값입니다')).toBeInTheDocument()
  })

  it('HAVING에서 빠지는 그룹은 흐리게 지운다', () => {
    const having = { ...grouped, groups: [{ ...grouped.groups[0], keep: true }, { ...grouped.groups[1], keep: false }] }
    show(select(table(ORDERS, 'o'), null, null, null, { group: g({ having: { text: 'COUNT(*) > 5', complete: true, blocked: null } }) }), withGroup(ready(having)))
    expect(rowsOf('그룹 결과')[1].className).toContain('dropped')
    expect(screen.getByText('HAVING: 보여 준 그룹 2개 중 1개가 빠졌습니다')).toBeInTheDocument()
  })

  it('집계만 쓰면 모든 행이 한 그룹으로', () => {
    const one: GroupSample = { ...grouped, keys: [], aggregates: ['COUNT(*)'], totalGroups: 1, groups: [{ keys: [], values: [40], size: 40, keep: null, members: [['1001', 'C01']] }] }
    show(select(table(ORDERS, 'o'), null, null, null, { group: g({ keys: [], aggregates: ['COUNT(*)'], implicit: true }) }), withGroup(ready(one)))
    expect(within(screen.getByRole('table', { name: '그룹 결과' })).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['COUNT(*)', '모인 행'])
    expect(screen.getByText('집계 함수만 있어 모든 행(40행)이 한 행으로 접힙니다')).toBeInTheDocument()
  })

  it('쓰는 중·막힌 단어·불러오는 중·DB 오류', () => {
    const cases: [GroupShape, Samples['grouped'], string][] = [
      [g({ complete: false }), idle, 'GROUP BY 기준 입력 대기'],
      [g({ blocked: 'NEXTVAL' }), idle, '데이터를 바꿀 수 있는 기준(NEXTVAL)은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요'],
      [g(), { status: 'loading' }, '같은 값끼리 모으는 중'],
      [g(), { status: 'error', error: 'ORA-00979: not a GROUP BY expression' }, 'GROUP BY를 아직 확인할 수 없습니다: ORA-00979: not a GROUP BY expression'],
    ]
    for (const [group, f, text] of cases) {
      const { unmount } = show(select(table(ORDERS, 'o'), null, null, null, { group }), withGroup(f))
      expect(screen.getByText(text)).toBeInTheDocument()
      unmount()
    }
  })

  it('조인이면 합쳐진 테이블의 행을 그룹끼리 모은다', () => {
    const joinedGroups: GroupSample = {
      left: { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'] },
      right: { table: 'CUSTOMERS', columns: ['CUSTOMER_ID', 'NAME'] },
      keys: ['c.NAME'],
      aggregates: ['COUNT(*)'],
      totalGroups: 1,
      groups: [{ keys: ['김하늘'], values: [2], size: 2, keep: null, members: [['1001', 'C01', 'C01', '김하늘'], ['1004', 'C01', 'C01', '김하늘']] }],
    }
    show({ ...joined('INNER'), group: g({ keys: ['c.NAME'], aggregates: ['COUNT(*)'], joinCall: 'c' }) } as QueryShape, { ...all, grouped: ready(joinedGroups) })
    const rows = rowsOf('합쳐진 테이블 INNER JOIN 결과')
    expect(rows.map(cells)).toEqual([
      ['1001', 'C01', 'C01', '김하늘'],
      ['1004', 'C01', 'C01', '김하늘'],
    ])
    expect(rows.every((r) => r.className.includes('grp-0'))).toBe(true)
    expect(rowsOf('그룹 결과').map(cells)).toEqual([['김하늘', '2', '2행 → 1행']])
  })

  it('GROUP BY와 함께 쓴 ORDER BY는 그룹 순서로 알린다', () => {
    const order: OrderShape = { text: 'COUNT(*) DESC', items: [{ expr: 'COUNT(*)', dir: 'DESC', nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
    show(select(table(ORDERS, 'o'), null, null, null, { group: g(), order }), withGroup(ready(grouped)))
    expect(screen.getByText('그룹을 ORDER BY COUNT(*) DESC 순서로 놓았습니다')).toBeInTheDocument()
    expect(screen.queryByText('순서를 정하는 중')).not.toBeInTheDocument()
  })

  it('WHERE와 함께면 조건에 맞는 행만 모았다고 알린다', () => {
    const where: WhereShape = { text: 'o.ORDER_ID > 1', complete: true, blocked: null, baseCall: 'o', joinCall: null }
    show(select(table(ORDERS, 'o'), null, null, where, { group: g() }), { ...withGroup(ready(grouped)), filtered: ready({ ...ordersSample, keep: [false, true, true] }) })
    expect(screen.getByText('WHERE 조건에 맞는 행만 그룹으로 모았습니다')).toBeInTheDocument()
    expect(screen.queryByText(/조건에 맞지 않아 빠졌습니다/)).not.toBeInTheDocument()
  })
})

describe('ChangeCanvas 데이터 변경 미리보기', () => {
  const dml = (extra: Partial<DmlShape> = {}): DmlShape => ({
    state: 'dml',
    kind: 'DELETE',
    table: table(ORDERS, 'o'),
    call: 'o',
    where: { text: "o.CUSTOMER_ID = 'C99'", complete: true, blocked: null },
    sets: [],
    columns: [],
    values: [],
    select: null,
    complete: true,
    blocked: null,
    ...extra,
  })
  const preview = (p: Partial<DmlPreview>): Samples => ({
    ...none,
    preview: ready({ kind: 'DELETE', table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'], before: [], after: [], changed: [], omitted: [], total: 0, whole: false, ...p }),
  })
  const run = '실행 버튼을 눌러야 실제로 반영됩니다'

  it('DELETE: 지워질 행을 빨갛게', () => {
    show(dml(), preview({ before: [['1003', 'C99']], total: 1 }))
    const rows = rowsOf('ORDERS 지워질 행')
    expect(rows.map(cells)).toEqual([['1003', 'C99']])
    expect(rows[0].className).toContain('tone-delete')
    expect(screen.getByText(`1행이 삭제됩니다. ${run}`)).toBeInTheDocument()
  })

  it('조건 없는 DELETE는 모든 행이라고 경고한다', () => {
    show(dml({ where: null }), preview({ before: [['1001', 'C01']], total: 40, whole: true }))
    const warn = screen.getByText(`WHERE가 없어 모든 행(40행)이 삭제됩니다. ${run} (그중 1행을 보여 줍니다)`)
    expect(warn.className).toBe('live-error')
  })

  it('UPDATE: 바뀌는 칸에 전 → 후를 노랗게', () => {
    show(
      dml({ kind: 'UPDATE', sets: [{ column: 'CUSTOMER_ID', expr: "'C01'" }] }),
      preview({ kind: 'UPDATE', before: [['1003', 'C99']], after: [['1003', 'C01']], changed: ['CUSTOMER_ID'], total: 1 }),
    )
    const row = rowsOf('ORDERS 바뀔 행')[0]
    expect(row.className).toContain('tone-change')
    const [, changed] = within(row).getAllByRole('cell')
    expect(changed.textContent).toBe('C99 → C01')
    expect(changed.className).toContain('changed')
    expect(screen.getByText(`1행이 바뀝니다. ${run}`)).toBeInTheDocument()
  })

  it('INSERT: 들어갈 행을 초록으로, 값을 주지 않은 칸은 기본값', () => {
    show(
      dml({ kind: 'INSERT', where: null, columns: ['ORDER_ID'], values: [['1005']] }),
      preview({ kind: 'INSERT', after: [['1005', null]], omitted: ['CUSTOMER_ID'], total: 1 }),
    )
    const row = rowsOf('ORDERS 추가될 행')[0]
    expect(row.className).toContain('tone-insert')
    expect(cells(row)).toEqual(['1005', '기본값'])
    expect(screen.getByText(`1행이 추가됩니다. ${run}`)).toBeInTheDocument()
  })

  it('바뀌는 행이 없으면 그렇게 알린다', () => {
    show(dml(), preview({ total: 0 }))
    expect(screen.getByText('조건에 맞는 행이 없어 바뀌는 것이 없습니다')).toBeInTheDocument()
  })

  it('쓰는 중·막힌 단어·찾는 중·오류·없는 테이블', () => {
    const cases: [DmlShape, Samples, string][] = [
      [dml({ complete: false }), none, '바뀔 행을 보려면 문장을 마저 쓰세요'],
      [dml({ blocked: 'NEXTVAL' }), none, '데이터를 바꿀 수 있는 식(NEXTVAL)이 있어 미리 보여 주지 않습니다. 실행 버튼으로 확인하세요'],
      [dml(), { ...none, preview: { status: 'loading' } }, '바뀔 행을 찾는 중'],
      [dml(), { ...none, preview: { status: 'error', error: 'Column "X" not found' } }, '미리보기를 아직 만들 수 없습니다: Column "X" not found'],
      [dml({ table: { kind: 'unknown', text: 'ordrs' }, complete: false }), none, '테이블 목록에 없는 이름'],
    ]
    for (const [shape, samples, text] of cases) {
      const { unmount } = show(shape, samples)
      expect(screen.getByText(text)).toBeInTheDocument()
      unmount()
    }
  })

  it('문장 종류가 바뀌면 표를 통째로 바꿔 이전 행이 섞이지 않는다', () => {
    const { rerender } = show(
      dml({ kind: 'UPDATE', sets: [{ column: 'CUSTOMER_ID', expr: "'X'" }] }),
      preview({ kind: 'UPDATE', before: [['1001', 'C01']], after: [['1001', 'X']], changed: ['CUSTOMER_ID'], total: 1 }),
    )
    rerender(
      <ChangeCanvas
        shape={dml({ kind: 'INSERT', where: null, values: [['9', "'C9'"]] })}
        samples={preview({ kind: 'INSERT', after: [['9', 'C9']], total: 1 })}
        connected
      />,
    )
    expect(rowsOf('ORDERS 추가될 행').map(cells)).toEqual([['9', 'C9']])
  })
})
