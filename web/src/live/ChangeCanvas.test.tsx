import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import type { DmlPreview, GroupSample, JoinSample, LimitSample, TableInfo, TableSample } from '../api'
import ChangeCanvas from './ChangeCanvas'
import type { RowTrace } from './useRowTrace'

vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), rehearse: vi.fn() }))
import type { DdlShape } from './ddl'
import type { DmlShape, GroupShape, HierarchyShape, JoinKind, JoinShape, LimitShape, OrderShape, OutputShape, Picked, QueryShape, Slot, WhereShape } from './queryShape'
import { subqueryKey } from './queryShape'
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
/** 테스트에서 쓰는 조인: 쓰지 않은 필드는 단순한 ON 조인의 기본값 */
type JoinLike = Pick<JoinShape, 'kind' | 'table' | 'on' | 'issue'> & Partial<JoinShape>
const joinOf = (j: JoinLike): JoinShape => ({
  how: 'ON',
  call: j.table.kind === 'table' ? (j.table.alias ?? j.table.table.name) : null,
  cond: j.on ? `o.${j.on.left} = c.${j.on.right}` : null,
  cross: false,
  using: [],
  ...j,
})
const select = (
  base: Slot,
  join: JoinLike | null = null,
  note: string | null = null,
  where: (Omit<WhereShape, 'subqueries'> & Partial<WhereShape>) | null = null,
  more: {
    order?: OrderShape | null
    picked?: Picked | null
    group?: GroupShape | null
    output?: (Omit<OutputShape, 'scalarSubquery'> & Partial<OutputShape>) | null
    distinct?: boolean
    limit?: LimitShape | null
    prior?: JoinLike[]
  } = {},
): QueryShape => ({
  state: 'select',
  with: null,
  result: null,
  base,
  baseCall: base.kind === 'table' ? (base.alias ?? base.table.name) : null,
  prior: (more.prior ?? []).map(joinOf),
  join: join ? joinOf(join) : null,
  where: where ? { subqueries: [], ...where } : null,
  order: more.order ?? null,
  picked: more.picked ?? null,
  group: more.group ?? null,
  output: more.output ? { scalarSubquery: false, ...more.output } : null,
  distinct: more.distinct ?? false,
  limit: more.limit ?? null,
  note,
})
const joined = (kind: JoinKind): QueryShape =>
  select(table(ORDERS, 'o'), { kind, table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null })

const none: Samples = {
  base: idle,
  right: idle,
  join: idle,
  filtered: idle,
  grouped: idle,
  preview: idle,
  projected: idle,
  limited: idle,
  chain: idle,
  subqueries: new Map(),
  setop: idle,
  windowed: idle,
  result: idle,
  hierarchy: idle,
  hierarchyStats: idle,
  ddl: idle,
  change: idle,
}
const all: Samples = {
  base: ready(ordersSample),
  right: ready(customersSample),
  join: ready(joinSample),
  filtered: idle,
  grouped: idle,
  preview: idle,
  projected: idle,
  limited: idle,
  chain: idle,
  subqueries: new Map(),
  setop: idle,
  windowed: idle,
  result: idle,
  hierarchy: idle,
  hierarchyStats: idle,
  ddl: idle,
  change: idle,
}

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

  it('단계 그림이 없는 부분의 안내', () => {
    show(select(table(ORDERS), null, 'WHERE: DB가 문장 전체를 실행한 최종 결과 표로 바로 보여 줍니다'), { ...none, base: ready(ordersSample) })
    expect(screen.getByText('WHERE: DB가 문장 전체를 실행한 최종 결과 표로 바로 보여 줍니다')).toBeInTheDocument()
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
    unsupported: null,
    baseCall: 'o',
    joinCall: null,
    subqueries: [],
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
    expect(screen.getByText('WHERE 조건을 적용하다 DB 오류가 났습니다: Column "X" not found')).toBeInTheDocument()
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
      [o(), { status: 'error', error: 'Column "X" not found' }, 'ORDER BY를 적용하다 DB 오류가 났습니다: Column "X" not found'],
    ]
    for (const [order, f, text] of cases) {
      const { unmount } = show(select(table(ORDERS, 'o'), null, null, null, { order }), withOrder(f))
      expect(screen.getByText(text)).toBeInTheDocument()
      unmount()
    }
  })

  it('WHERE와 함께면 남은 행만 순서대로', () => {
    const where: WhereShape = { text: 'o.ORDER_ID > 1001', complete: true, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] }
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
    sets: null,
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

  const three: GroupSample = {
    ...grouped,
    groups: [
      { keys: ['C01'], values: [12, 99], size: 12, keep: null, members: [], windowValues: [1], duplicate: false, cut: false },
      { keys: ['C02'], values: [3, 7], size: 3, keep: null, members: [], windowValues: [2], duplicate: false, cut: true },
      { keys: ['C03'], values: [3, 5], size: 3, keep: null, members: [], windowValues: [2], duplicate: true, cut: null },
    ],
    survivors: 4,
    finalGroups: 1,
  }

  it('분석 함수 값은 그룹 결과의 새 컬럼으로', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { group: g({ windows: [{ label: 'RNK', expr: 'RANK() OVER (ORDER BY COUNT(*))' }] }) }), withGroup(ready(three)))
    const result = screen.getByRole('table', { name: '그룹 결과' })
    expect(within(result).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['o.CUSTOMER_ID', 'COUNT(*)', 'SUM(o.ORDER_ID)', 'RNK', '모인 행'])
    expect(rowsOf('그룹 결과').map(cells)[1]).toEqual(['C02', '3', '7', '2', '3행 → 1행'])
    expect(screen.getByText('분석 함수 RNK: 그룹으로 접은 결과 행을 놓고 계산합니다(새 컬럼)')).toBeInTheDocument()
  })

  it('DISTINCT로 빠지는 그룹과 행 개수 제한으로 잘리는 그룹', () => {
    const limit = { count: 1, offset: 0, syntax: 'FETCH' as const, complete: true, issue: null }
    show(select(table(ORDERS, 'o'), null, null, null, { group: g({ distinctOn: ['COUNT(*)'], limit }) }), withGroup(ready(three)))
    const tones = rowsOf('그룹 결과').map((r) => r.className.match(/tone-\w+/)?.[0])
    expect(tones).toEqual(['tone-plain', 'tone-cut', 'tone-duplicate'])
    expect(screen.getByText('DISTINCT: 보여 준 그룹 중 1개는 앞 그룹과 SELECT 결과가 같아 한 번만 남습니다(줄 그은 행). 중복을 뺀 그룹은 4개입니다')).toBeInTheDocument()
    expect(screen.getByText('FETCH FIRST 1: 정렬한 그룹 중 앞의 1개만 남고 나머지는 잘립니다(빨간 점선 아래 흐린 행). 최종 1행')).toBeInTheDocument()
  })

  it('GROUP BY 없이 HAVING만 쓰면 모든 행이 한 그룹', () => {
    const one: GroupSample = { ...grouped, keys: [], aggregates: [], totalGroups: 1, groups: [{ keys: [], values: [], size: 7, keep: false, members: [] }] }
    show(select(table(ORDERS, 'o'), null, null, null, { group: g({ keys: [], aggregates: [], implicit: true, having: { text: 'COUNT(*) > 9', complete: true, blocked: null } }) }), withGroup(ready(one)))
    expect(screen.getByText('GROUP BY 없이 HAVING을 써서 모든 행(7행)이 한 그룹이 되고, HAVING이 그 그룹을 남길지 정합니다')).toBeInTheDocument()
    expect(screen.getByText('HAVING: 보여 준 그룹 1개 중 1개가 빠졌습니다')).toBeInTheDocument()
  })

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
      [g(), { status: 'error', error: 'ORA-00979: not a GROUP BY expression' }, 'GROUP BY 계산 오류: ORA-00979: not a GROUP BY expression'],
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
    const where: WhereShape = { text: 'o.ORDER_ID > 1', complete: true, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] }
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

  it('실행하면 DB가 거절할 이유(키가 겹침 등)를 오류로 알린다', () => {
    show(
      dml({ kind: 'INSERT', where: null }),
      preview({ kind: 'INSERT', after: [['1001', 'C01']], total: 1, problems: ['기본 키 ORDER_ID 값이 이미 있는 행과 겹칩니다([1001])'] }),
    )
    const line = screen.getByText('실행하면 DB가 오류를 냅니다: 기본 키 ORDER_ID 값이 이미 있는 행과 겹칩니다([1001])')
    expect(line.className).toBe('live-error')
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
      [dml(), { ...none, preview: { status: 'error', error: 'Column "X" not found' } }, '미리보기 오류: Column "X" not found'],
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

describe('ChangeCanvas SELECT 결과(계산 컬럼)', () => {
  const out = (items: [string, string, boolean][], more: Partial<OutputShape> = {}): OutputShape => ({
    items: items.map(([expr, label, computed]) => ({ expr, label, computed })),
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
    scalarSubquery: false,
    window: null,
    ...more,
  })
  const calc = out([
    ['o.ORDER_ID', 'ORDER_ID', false],
    ['o.ORDER_ID * 2', 'DOUBLE', true],
  ])

  it('DB가 계산한 값으로 결과 표를 만들고 새로 생긴 컬럼을 표시한다', () => {
    const projected = ready({ ...ordersSample, values: [[1001, 2002], [1002, 2004], [1003, 2006]] })
    show(select(table(ORDERS, 'o'), null, null, null, { output: calc }), { ...none, base: ready(ordersSample), projected })
    const result = screen.getByRole('table', { name: 'SELECT 결과' })
    const heads = within(result).getAllByRole('columnheader')
    expect(heads.map((h) => h.textContent)).toEqual(['ORDER_ID', 'DOUBLE'])
    expect(heads.map((h) => h.classList.contains('col-new'))).toEqual([false, true])
    expect(rowsOf('SELECT 결과').map(cells)).toEqual([
      ['1001', '2002'],
      ['1002', '2004'],
      ['1003', '2006'],
    ])
    expect(screen.getByText('SELECT: 새로 계산한 컬럼 1개(DOUBLE)는 DB가 대표 행마다 계산한 값입니다')).toBeInTheDocument()
  })

  it('WHERE에서 빠진 행은 결과에 없고 ORDER BY 순위대로 놓는다', () => {
    const projected = ready({ ...ordersSample, keep: [true, false, true], rank: [1, 2, 0], values: [[1001, 2002], [1002, 2004], [1003, 2006]] })
    show(select(table(ORDERS, 'o'), null, null, null, { output: calc }), { ...none, base: ready(ordersSample), projected })
    expect(rowsOf('SELECT 결과').map(cells)).toEqual([
      ['1003', '2006'],
      ['1001', '2002'],
    ])
  })

  it('조인 결과의 행마다 계산하고, 조인 종류에 따라 짝 없는 행을 남긴다', () => {
    const projected = ready({
      ...joinSample,
      matched: joinSample.matched.map((m) => ({ ...m, values: [m.left[0], `${m.right[1]}!`] as (string | number)[] })),
      leftOnlyValues: [[1003, '-']],
      rightOnlyValues: [[null, '박서연!']],
    })
    const output = out([
      ['o.ORDER_ID', 'ORDER_ID', false],
      ["NVL(c.NAME, '-') || '!'", 'NAME2', true],
    ])
    const { unmount } = show({ ...joined('LEFT'), output } as QueryShape, { ...all, projected })
    expect(rowsOf('SELECT 결과').map(cells)).toEqual([
      ['1001', '김하늘!'],
      ['1002', '이도윤!'],
      ['1003', '-'],
    ])
    unmount()
    show({ ...joined('INNER'), output } as QueryShape, { ...all, projected })
    expect(rowsOf('SELECT 결과').map(cells)).toEqual([
      ['1001', '김하늘!'],
      ['1002', '이도윤!'],
    ])
  })

  it('계산 중·오류·아직 못 하는 컬럼', () => {
    const cases: [OutputShape, Samples, string][] = [
      [calc, { ...none, base: ready(ordersSample), projected: { status: 'loading' } }, 'SELECT 결과를 계산하는 중'],
      [calc, { ...none, base: ready(ordersSample), projected: { status: 'error', error: 'Column "X" not found' } }, 'SELECT 식 계산 오류: Column "X" not found'],
      [out([['ROWNUM', 'ROWNUM', true]], { unsupported: 'ROWNUM 컬럼은 DB가 실행한 최종 결과 표에서 값을 보여 줍니다' }), { ...none, base: ready(ordersSample) }, 'ROWNUM 컬럼은 DB가 실행한 최종 결과 표에서 값을 보여 줍니다'],
    ]
    for (const [output, samples, text] of cases) {
      const { unmount } = show(select(table(ORDERS, 'o'), null, null, null, { output }), samples)
      expect(screen.getByText(text)).toBeInTheDocument()
      unmount()
    }
  })

  it('계산 컬럼이 없으면 결과 표를 따로 만들지 않는다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { output: out([['o.ORDER_ID', 'ORDER_ID', false]]) }), { ...none, base: ready(ordersSample) })
    expect(screen.queryByRole('table', { name: 'SELECT 결과' })).toBeNull()
  })
})

describe('ChangeCanvas DISTINCT', () => {
  const output: OutputShape = {
    items: [{ expr: 'o.CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false }],
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
    scalarSubquery: false,
    window: null,
  }
  const groups: GroupSample = {
    left: { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'] },
    right: null,
    keys: ['o.CUSTOMER_ID'],
    aggregates: [],
    totalGroups: 3,
    groups: [
      { keys: ['C01'], values: [], size: 2, keep: null, members: [['1001', 'C01'], ['1004', 'C01']] },
      { keys: ['C02'], values: [], size: 1, keep: null, members: [['1002', 'C02']] },
    ],
  }

  it('같은 값의 행을 같은 색으로 묶고 한 행으로 합친다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { output, distinct: true }), { ...none, base: ready(ordersSample), grouped: ready(groups) })
    expect(rowsOf('ORDERS 대표 행').map((r) => r.className.match(/grp-\d/)?.[0])).toEqual(['grp-0', 'grp-0', 'grp-1'])
    const result = screen.getByRole('table', { name: '중복 제거 결과' })
    expect(within(result).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['CUSTOMER_ID', '합쳐진 행'])
    expect(rowsOf('중복 제거 결과').map(cells)).toEqual([
      ['C01', '2행 → 1행'],
      ['C02', '1행 → 1행'],
    ])
    expect(screen.getByText('DISTINCT: 같은 값의 행이 한 행으로 합쳐집니다. 중복을 뺀 결과는 전체 3행입니다')).toBeInTheDocument()
  })

  it('SELECT에 없는 기준의 ORDER BY는 중복을 뺀 결과의 순서를 최종 결과 표에서 보라고 안내', () => {
    const order = { text: 'o.AMOUNT DESC', items: [{ expr: 'o.AMOUNT', dir: 'DESC' as const, nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
    show(select(table(ORDERS, 'o'), null, null, null, { output, distinct: true, order }), { ...none, base: ready(ordersSample), grouped: ready(groups) })
    expect(screen.getByText('ORDER BY o.AMOUNT DESC: SELECT에 없는 기준이라 중복을 뺀 결과의 순서는 최종 결과 표에서 봅니다')).toBeInTheDocument()
  })

  it('합치는 중·오류', () => {
    const shape = select(table(ORDERS, 'o'), null, null, null, { output, distinct: true })
    const { unmount } = show(shape, { ...none, base: ready(ordersSample), grouped: { status: 'loading' } })
    expect(screen.getByText('같은 값의 행을 합치는 중')).toBeInTheDocument()
    unmount()
    show(shape, { ...none, base: ready(ordersSample), grouped: { status: 'error', error: 'bad' } })
    expect(screen.getByText('DISTINCT 계산 오류: bad')).toBeInTheDocument()
  })
})

describe('ChangeCanvas DISTINCT + 분석 함수', () => {
  const win = 'COUNT(*) OVER (PARTITION BY o.CUSTOMER_ID)'
  const output: OutputShape = {
    items: [
      { expr: 'o.CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false },
      { expr: win, label: 'CNT', computed: true },
    ],
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
    scalarSubquery: false,
    window: { label: 'CNT', func: 'COUNT', partition: ['o.CUSTOMER_ID'], order: [], frame: false, complete: true },
  }
  const windowed = ready({
    total: 3,
    partitions: 2,
    rows: [
      { values: ['C01', 2], partition: ['C01'] },
      { values: ['C01', 2], partition: ['C01'] },
      { values: ['C02', 1], partition: ['C02'] },
    ],
  })
  const groups: GroupSample = {
    left: { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'] },
    right: null,
    keys: ['o.CUSTOMER_ID', win],
    aggregates: [],
    totalGroups: 2,
    groups: [
      { keys: ['C01', 2], values: [], size: 2, keep: null, members: [['1001', 'C01'], ['1004', 'C01']] },
      { keys: ['C02', 1], values: [], size: 1, keep: null, members: [['1002', 'C02']] },
    ],
  }

  it('분석 함수를 행마다 먼저 계산한 표를 보여 준 뒤, 그 값까지 같은 행을 합친다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { output, distinct: true }), { ...none, base: ready(ordersSample), windowed, grouped: ready(groups) })
    expect(rowsOf('분석 함수 결과').map(cells)).toEqual([
      ['C01', '2'],
      ['C01', '2'],
      ['C02', '1'],
    ])
    expect(screen.getByText(/값은 전체 3행으로 DB가 계산했습니다\. DISTINCT는 이 값을 계산한 다음에 중복을 뺍니다$/)).toBeInTheDocument()
    const result = screen.getByRole('table', { name: '중복 제거 결과' })
    expect(within(result).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['CUSTOMER_ID', 'CNT', '합쳐진 행'])
    expect(rowsOf('중복 제거 결과').map(cells)).toEqual([
      ['C01', '2', '2행 → 1행'],
      ['C02', '1', '1행 → 1행'],
    ])
    expect(screen.getByText('DISTINCT: 분석 함수 값(CNT)까지 모두 같은 행이 한 행으로 합쳐집니다. 중복을 뺀 결과는 전체 2행입니다')).toBeInTheDocument()
    expect(screen.queryByText(/최종 결과 표에 나옵니다/)).toBeNull()
    // 계산 순서대로: 분석 함수를 행마다 계산한 표가 중복 제거 결과보다 앞
    const names = screen.getAllByRole('table').map((t) => t.getAttribute('aria-label'))
    expect(names.indexOf('분석 함수 결과')).toBeLessThan(names.indexOf('중복 제거 결과'))
  })
})

describe('ChangeCanvas 행 개수 제한', () => {
  const output: OutputShape = {
    items: [
      { expr: 'o.ORDER_ID', label: 'ORDER_ID', computed: false },
      { expr: 'o.CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false },
    ],
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
    scalarSubquery: false,
    window: null,
  }
  const lim = (extra: Partial<LimitShape> = {}): LimitShape => ({ count: 2, offset: 0, syntax: 'FETCH', complete: true, issue: null, ...extra })
  const order: OrderShape = { text: 'o.ORDER_ID DESC', items: [{ expr: 'o.ORDER_ID', dir: 'DESC', nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
  const sample = (extra: Partial<LimitSample> = {}): LimitSample => ({
    total: 7,
    resultCount: 2,
    offset: 0,
    count: 2,
    rows: [
      { pos: 0, state: 'kept', values: [1007, 'C02'] },
      { pos: 1, state: 'kept', values: [1006, null] },
      { pos: 2, state: 'cut', values: [1005, 'C09'] },
      { pos: 3, state: 'cut', values: [1004, 'C01'] },
    ],
    sorted: null,
    ...extra,
  })

  it('결과 순서의 번호와 함께 남는 행과 잘리는 행을 보여 준다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { output, order, limit: lim() }), { ...none, base: ready(ordersSample), limited: ready(sample()) })
    const result = screen.getByRole('table', { name: '행 개수 제한 결과' })
    expect(screen.getByText('결과를 ORDER BY o.ORDER_ID DESC 순서로 세운 뒤 자릅니다')).toBeInTheDocument()
    expect(within(result).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['#', 'ORDER_ID', 'CUSTOMER_ID'])
    const rows = rowsOf('행 개수 제한 결과')
    expect(rows.map(cells)).toEqual([
      ['1', '1007', 'C02'],
      ['2', '1006', 'NULL'],
      ['3', '1005', 'C09'],
      ['4', '1004', 'C01'],
    ])
    expect(rows.map((r) => r.className.match(/tone-\w+/)?.[0])).toEqual(['tone-plain', 'tone-plain', 'tone-cut', 'tone-cut'])
    expect(screen.getByText('FETCH: 전체 7행 중 앞의 2행만 남고 나머지는 잘립니다')).toBeInTheDocument()
  })

  it('PERCENT는 비율로 센 행 수, WITH TIES는 같은 값까지 남는 행 수', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { output, order, limit: lim({ count: 30, percent: true }) }), { ...none, base: ready(ordersSample), limited: ready(sample({ count: 30, resultCount: 3 })) })
    expect(screen.getByText('FETCH 30 PERCENT: 전체 7행의 30%를 올림한 3행만 남고 나머지는 잘립니다')).toBeInTheDocument()
    show(select(table(ORDERS, 'o'), null, null, null, { output, order, limit: lim({ count: 1, ties: true }) }), { ...none, base: ready(ordersSample), limited: ready(sample({ count: 1, resultCount: 2 })) })
    expect(screen.getByText('FETCH … WITH TIES: 앞의 1행에 더해 마지막 행과 ORDER BY 값이 같은 행까지 2행이 남습니다')).toBeInTheDocument()
  })

  it('OFFSET으로 건너뛴 행과 사이에서 생략한 행을 표시한다', () => {
    const data = sample({
      offset: 1,
      count: 5,
      resultCount: 5,
      total: 20,
      rows: [
        { pos: 0, state: 'skipped', values: [1, 'a'] },
        { pos: 1, state: 'kept', values: [2, 'b'] },
        { pos: 5, state: 'kept', values: [6, 'f'] },
        { pos: 6, state: 'cut', values: [7, 'g'] },
      ],
    })
    show(select(table(ORDERS, 'o'), null, null, null, { output, order, limit: lim({ offset: 1, count: 5 }) }), { ...none, base: ready(ordersSample), limited: ready(data) })
    const rows = rowsOf('행 개수 제한 결과')
    expect(rows.map(cells)).toEqual([
      ['1', '1', 'a'],
      ['2', '2', 'b'],
      ['⋯', '⋯', '⋯'],
      ['6', '6', 'f'],
      ['7', '7', 'g'],
    ])
    expect(rows.map((r) => r.className.match(/tone-\w+/)?.[0])).toEqual(['tone-skip', 'tone-plain', 'tone-gap', 'tone-plain', 'tone-cut'])
    expect(screen.getByText('FETCH: 전체 20행 중 앞의 1행을 건너뛰고 다음 5행만 남습니다')).toBeInTheDocument()
  })

  it('ORDER BY 위치 번호를 정하지 못하면 오류가 아니라 최종 결과 표에서 보라고 안내', () => {
    const s = select(table(ORDERS, 'o'))
    show({ ...s, order: { text: '1', items: [{ expr: '', dir: null, nulls: null }], complete: true, blocked: null, issue: null, unresolved: true, call: 'o', joinCall: null } } as QueryShape, {
      ...none,
      base: ready(ordersSample),
      result: ready({ columns: ['ORDER_ID'], rows: [[1]], total: 1 }),
    })
    expect(screen.getByText(/ORDER BY 1: \*가 어떤 컬럼인지 몰라 순서는 최종 결과 표에서 봅니다/)).toBeInTheDocument()
    expect(document.querySelector('.live-error')).toBeNull()
  })

  it('ORDER BY 없이 자르면 어떤 행이 남을지 정해지지 않았다고 알린다', () => {
    show(select(table(ORDERS, 'o'), null, null, null, { output, limit: lim({ syntax: 'LIMIT' }) }), { ...none, base: ready(ordersSample), limited: ready(sample()) })
    expect(screen.getByText('LIMIT: 전체 7행 중 앞의 2행만 남고 나머지는 잘립니다')).toBeInTheDocument()
    expect(screen.getByText('ORDER BY가 없으면 어떤 행이 남을지는 DB가 행을 읽는 순서에 따라 달라집니다')).toBeInTheDocument()
  })

  it('ROWNUM은 정렬 전에 자르고, 남은 행을 그 뒤에 정렬한 결과를 따로 보여 준다', () => {
    const data = sample({ count: 2, sorted: [[1006, null], [1007, 'C02']] })
    show(select(table(ORDERS, 'o'), null, null, null, { output, order, limit: lim({ syntax: 'ROWNUM' }) }), { ...none, base: ready(ordersSample), limited: ready(data) })
    expect(screen.getByRole('table', { name: '행 개수 제한 결과' })).toBeInTheDocument()
    expect(rowsOf('ROWNUM 뒤 ORDER BY 결과').map(cells)).toEqual([
      ['1006', 'NULL'],
      ['1007', 'C02'],
    ])
    expect(screen.getByText('ROWNUM: WHERE를 통과한 행에 읽은 순서대로 번호를 붙여 2행만 남깁니다')).toBeInTheDocument()
    expect(screen.queryByText(/순서로 세운 뒤 자릅니다/)).toBeNull()
    expect(
      screen.getByText('ORDER BY는 ROWNUM으로 자른 뒤에 남은 행만 정렬합니다. 정렬한 다음 앞의 행을 고르려면 FETCH FIRST n ROWS ONLY를 쓰세요'),
    ).toBeInTheDocument()
  })

  it('쓰는 중·찾는 중·오류·주의', () => {
    const base = { ...none, base: ready(ordersSample) }
    const cases: [LimitShape, Samples, string][] = [
      [lim({ complete: false }), base, '행 개수 제한 입력 대기'],
      [lim(), { ...base, limited: { status: 'loading' } }, '남는 행을 찾는 중'],
      [lim(), { ...base, limited: { status: 'error', error: 'Syntax error' } }, '행 개수 제한 계산 오류: Syntax error'],
      [lim({ syntax: 'ROWNUM', count: 0, issue: 'ROWNUM은 1부터 차례로 붙으므로 ROWNUM = 2는 행이 하나도 나오지 않습니다' }), base, 'ROWNUM은 1부터 차례로 붙으므로 ROWNUM = 2는 행이 하나도 나오지 않습니다'],
    ]
    for (const [limit, samples, text] of cases) {
      const { unmount } = show(select(table(ORDERS, 'o'), null, null, null, { output, order, limit }), samples)
      expect(screen.getByText(text)).toBeInTheDocument()
      unmount()
    }
  })
})

describe('ChangeCanvas WHERE의 ROWNUM', () => {
  it('미리 보여 주지 않는 모양이면 그 이유를 알린다', () => {
    const where: WhereShape = {
      text: 'ROWNUM > 2',
      complete: true,
      blocked: null,
      unsupported: 'ROWNUM 조건은 ROWNUM <= n, ROWNUM < n, ROWNUM = 1 모양만 미리 보여 줍니다',
      baseCall: 'o',
      joinCall: null,
      subqueries: [],
    }
    show(select(table(ORDERS, 'o'), null, null, where), { ...none, base: ready(ordersSample) })
    expect(screen.getByText('ROWNUM 조건은 ROWNUM <= n, ROWNUM < n, ROWNUM = 1 모양만 미리 보여 줍니다')).toBeInTheDocument()
    expect(screen.queryByText('조건에 맞는 행을 고르는 중')).toBeNull()
  })
})

describe('ChangeCanvas: JOIN 종류', () => {
  it('CROSS JOIN은 모든 조합이라고 알리고 결과 이름도 CROSS JOIN', () => {
    show(select(table(ORDERS, 'o'), { kind: 'INNER', how: 'CROSS', table: table(CUSTOMERS, 'c'), on: null, cond: null, cross: true, issue: null }), all)
    expect(screen.getByRole('table', { name: '합쳐진 테이블 CROSS JOIN 결과' })).toBeInTheDocument()
    expect(screen.getByText(/CROSS JOIN: 조건 없이 왼쪽의 모든 행이/)).toBeInTheDocument()
    expect(screen.queryByText('ON 조건 입력 대기')).toBeNull()
  })

  it('DB가 짝을 알려 주기 전에는 판정했다고 말하지 않는다', () => {
    show(select(table(ORDERS, 'o'), { kind: 'INNER', table: table(CUSTOMERS, 'c'), on: null, cond: 'o.CUSTOMER_ID = c.CUSTOMER_ID AND 1 = 1', issue: null }), {
      ...all,
      join: { status: 'loading' },
    })
    expect(screen.getByText('짝을 찾는 중')).toBeInTheDocument()
    expect(screen.queryByText('ON 조건을 DB가 행 쌍마다 판정해 짝을 정했습니다')).toBeNull()
  })

  it('AND로 이은 조건은 DB가 판정했다고 알린다', () => {
    show(select(table(ORDERS, 'o'), { kind: 'INNER', table: table(CUSTOMERS, 'c'), on: null, cond: "o.CUSTOMER_ID = c.CUSTOMER_ID AND c.NAME = 'a'", issue: null }), all)
    expect(screen.getByText('ON 조건을 DB가 행 쌍마다 판정해 짝을 정했습니다')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' })).toBeInTheDocument()
  })

  it('USING은 합쳐지는 컬럼을 알린다', () => {
    show(
      select(table(ORDERS, 'o'), {
        kind: 'LEFT',
        how: 'USING',
        table: table(CUSTOMERS, 'c'),
        on: null,
        cond: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
        using: [{ name: 'CUSTOMER_ID', expr: 'COALESCE(o.CUSTOMER_ID, c.CUSTOMER_ID)' }],
        issue: null,
      }),
      all,
    )
    expect(screen.getByText(/USING \(CUSTOMER_ID\): 두 쪽의 CUSTOMER_ID 값이 같은 행끼리/)).toBeInTheDocument()
  })

  it('(+) 표기는 바깥 조인 이름과 뜻을 알린다', () => {
    show(
      select(table(ORDERS, 'o'), { kind: 'LEFT', how: 'PLUS', table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, cond: 'o.customer_id = c.customer_id', issue: null }),
      all,
    )
    expect(screen.getByRole('table', { name: '합쳐진 테이블 LEFT JOIN (+) 결과' })).toBeInTheDocument()
    expect(screen.getByText("(+) 표기: c 쪽에 (+)를 붙여, 짝이 없는 o 행도 c 칸을 NULL로 채워 남기는 LEFT JOIN입니다(LEFT JOIN … ON o.customer_id = c.customer_id와 같음)")).toBeInTheDocument()
  })

  it('USING을 쓰는 중이면 USING 대기', () => {
    show(select(table(ORDERS, 'o'), { kind: 'INNER', how: 'USING', table: table(CUSTOMERS, 'c'), on: null, issue: null }), { ...none, base: ready(ordersSample), right: ready(customersSample) })
    expect(screen.getByText('USING (컬럼) 입력 대기')).toBeInTheDocument()
  })

  it('같은 테이블을 두 번 부르면 셀프 조인이라고 알린다', () => {
    show(select(table(ORDERS, 'a'), { kind: 'INNER', table: table(ORDERS, 'b'), on: null, cond: 'a.CUSTOMER_ID = b.CUSTOMER_ID', issue: null }), all)
    expect(screen.getByText('셀프 조인: ORDERS을(를) a, b(으)로 여러 번 불러 서로 잇습니다')).toBeInTheDocument()
    // 같은 테이블 두 개는 별칭으로 구분한다.
    expect(screen.getByRole('table', { name: 'ORDERS a 대표 행' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'ORDERS b 대표 행' })).toBeInTheDocument()
  })

  it('셋 이상: 앞에서 이은 결과가 왼쪽에 놓인다', () => {
    const ITEMS = t('ITEMS', 'ORDER_ID', 'ITEM')
    const chain: JoinSample = {
      left: { table: 'ORDERS ⋈ CUSTOMERS', columns: ['ORDER_ID', 'CUSTOMER_ID', 'CUSTOMER_ID', 'NAME'] },
      right: { table: 'ITEMS', columns: ['ORDER_ID', 'ITEM'] },
      matched: [{ left: [1001, 'C01', 'C01', '김하늘'], right: [1001, 'pen'] }],
      leftOnly: [[1002, 'C02', 'C02', '이도윤']],
      rightOnly: [],
    }
    const first: JoinLike = { kind: 'INNER', table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null }
    const shape = select(table(ORDERS, 'o'), { kind: 'INNER', table: table(ITEMS, 'i'), on: { left: 'ORDER_ID', right: 'ORDER_ID' }, cond: 'i.ORDER_ID = o.ORDER_ID', issue: null }, null, null, { prior: [first] })
    show(shape, { ...none, right: ready({ table: 'ITEMS', columns: ['ORDER_ID', 'ITEM'], rows: [[1001, 'pen']] }), join: ready(chain) })
    const left = screen.getByRole('table', { name: 'ORDERS ⋈ CUSTOMERS 앞에서 이은 결과' })
    expect(within(left).getAllByRole('row')).toHaveLength(3)
    expect(screen.getByText('앞에서 이은 결과(ORDERS ⋈ CUSTOMERS)에 ITEMS을(를) INNER JOIN으로 잇습니다')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '합쳐진 테이블 INNER JOIN 결과' })).toBeInTheDocument()
  })

  it('셋 이상에서 마지막 조건을 쓰는 중이면 앞 조인의 결과를 왼쪽에 둔다', () => {
    const ITEMS = t('ITEMS', 'ORDER_ID', 'ITEM')
    const first: JoinLike = { kind: 'INNER', table: table(CUSTOMERS, 'c'), on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null }
    const shape = select(table(ORDERS, 'o'), { kind: 'INNER', table: table(ITEMS, 'i'), on: null, issue: null }, null, null, { prior: [first] })
    show(shape, { ...none, chain: ready(joinSample), right: ready({ table: 'ITEMS', columns: ['ORDER_ID', 'ITEM'], rows: [[1001, 'pen']] }) })
    const left = screen.getByRole('table', { name: 'ORDERS ⋈ CUSTOMERS 앞에서 이은 결과' })
    // INNER: 짝 있는 두 행만
    expect(within(left).getAllByRole('row')).toHaveLength(3)
    expect(screen.getByText('ON 조건 입력 대기')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: 인라인 뷰와 서브쿼리', () => {
  it('인라인 뷰를 실행하는 동안 자리를 보여 주고, 실행하면 테이블처럼 그린다', () => {
    const sql = 'SELECT CUSTOMER_ID, COUNT(*) AS N FROM orders GROUP BY CUSTOMER_ID'
    show(select({ kind: 'derived', sql, alias: 'v', closed: true }), { ...none, subqueries: new Map([[sql, { status: 'loading' }]]) })
    expect(screen.getByText('인라인 뷰 실행 중')).toBeInTheDocument()
    const view: Slot = { kind: 'table', table: { name: 'v', columns: [{ name: 'CUSTOMER_ID', type: '' }, { name: 'N', type: '' }] }, alias: 'v', subquery: sql }
    show(select(view), {
      ...none,
      base: ready({ table: 'v', columns: ['CUSTOMER_ID', 'N'], rows: [['C01', 2]] }),
      subqueries: new Map([[sql, ready({ columns: ['CUSTOMER_ID', 'N'], rows: [['C01', 2]], total: 3 })]]),
    })
    expect(screen.getByRole('table', { name: '인라인 뷰 대표 행' })).toBeInTheDocument()
    expect(screen.getByText('인라인 뷰: FROM 속 서브쿼리를 DB가 먼저 실행한 결과(전체 3행)를 테이블처럼 씁니다')).toBeInTheDocument()
  })

  it('실행할 수 없는 인라인 뷰는 이유를 보인다', () => {
    const sql = 'SELECT nope FROM orders'
    show(select({ kind: 'derived', sql, alias: 'v', closed: true }), { ...none, subqueries: new Map([[sql, { status: 'error', error: 'Column "NOPE" not found' }]]) })
    expect(screen.getByText('인라인 뷰를 실행할 수 없습니다: Column "NOPE" not found')).toBeInTheDocument()
  })

  it('IN 서브쿼리는 DB가 먼저 실행한 결과를 보여 준다', () => {
    const sql = 'SELECT CUSTOMER_ID FROM customers'
    const where: WhereShape = {
      text: `o.CUSTOMER_ID IN (${sql})`,
      complete: true,
      blocked: null,
      unsupported: null,
      baseCall: 'o',
      joinCall: null,
      subqueries: [{ sql, role: 'IN', correlated: false }],
    }
    show(select(table(ORDERS, 'o'), null, null, where), {
      ...none,
      base: ready(ordersSample),
      filtered: ready({ ...ordersSample, keep: [true, true, false] }),
      subqueries: new Map([[sql, ready({ columns: ['CUSTOMER_ID'], rows: [['C01'], ['C02']], total: 2 })]]),
    })
    const box = screen.getByRole('table', { name: 'IN 서브쿼리 결과' })
    expect(within(box).getAllByRole('row')).toHaveLength(3)
    expect(screen.getByText('IN (서브쿼리): DB가 서브쿼리를 먼저 실행한 결과 2행 중 하나와 같은 값을 가진 행만 남습니다')).toBeInTheDocument()
    expect(screen.getByText('대표 행 3개 중 1개가 조건에 맞지 않아 빠졌습니다')).toBeInTheDocument()
  })

  it('상관 서브쿼리는 따로 실행하지 않고 행마다 다시 실행한다고 알린다', () => {
    const where: WhereShape = {
      text: 'EXISTS (SELECT 1 FROM customers c WHERE c.CUSTOMER_ID = o.CUSTOMER_ID)',
      complete: true,
      blocked: null,
      unsupported: null,
      baseCall: 'o',
      joinCall: null,
      subqueries: [{ sql: 'SELECT 1 FROM customers c WHERE c.CUSTOMER_ID = o.CUSTOMER_ID', role: 'EXISTS', correlated: true }],
    }
    show(select(table(ORDERS, 'o'), null, null, where), { ...none, base: ready(ordersSample) })
    expect(screen.getByText(/상관 서브쿼리\(EXISTS\): 바깥 행마다 그 행의 값을 넣어 다시 실행합니다/)).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: /서브쿼리 결과/ })).toBeNull()
  })
})


describe('ChangeCanvas: 집합 연산', () => {
  const shape: QueryShape = {
    state: 'setop',
    with: null,
    branches: [
      { sql: 'SELECT CUSTOMER_ID FROM orders', complete: true },
      { sql: 'SELECT CUSTOMER_ID FROM customers', complete: true },
    ],
    ops: ['MINUS'],
    whole: 'SELECT CUSTOMER_ID FROM orders MINUS SELECT CUSTOMER_ID FROM customers',
    result: { sql: 'SELECT CUSTOMER_ID FROM orders MINUS SELECT CUSTOMER_ID FROM customers', complete: true, blocked: null },
    complete: true,
    blocked: null,
    note: null,
  }
  const data = {
    branches: [
      { columns: ['CUSTOMER_ID'], rows: [['C01'], ['C09']], inResult: [false, true], total: 4 },
      { columns: ['CUSTOMER_ID'], rows: [['C01']], inResult: [false], total: 3 },
    ],
    columns: ['CUSTOMER_ID'],
    rows: [['C09']],
    total: 1,
  }

  it('가지마다 결과, 빠지는 행은 흐리게, 최종 결과', () => {
    show(shape, { ...none, setop: ready(data) })
    const first = screen.getByRole('table', { name: '1번째 SELECT 결과' })
    const rows = within(first).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveClass('tone-dim')
    expect(rows[1]).toHaveClass('tone-plain')
    expect(within(screen.getByRole('table', { name: 'MINUS 결과' })).getByText('C09')).toBeInTheDocument()
    expect(screen.getByText('MINUS: 첫째 SELECT에서 둘째 SELECT에도 있는 행을 뺍니다. 흐린 행이 빠지는 행입니다. 결과 1행')).toBeInTheDocument()
  })

  it('집합 연산 결과도 50행까지 펼침', async () => {
    const onResultRows = vi.fn()
    render(<ChangeCanvas shape={shape} samples={{ ...none, setop: ready({ ...data, total: 4000 }) }} connected onResultRows={onResultRows} />)
    expect(screen.getByText(/전체 4,000행 중 앞의/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '50행까지 보기' }))
    expect(onResultRows).toHaveBeenLastCalledWith(50)
  })

  it('UNION은 합쳐진 중복 수를 알린다', () => {
    show({ ...shape, ops: ['UNION'] }, { ...none, setop: ready({ ...data, total: 5 }) })
    expect(screen.getByText('UNION: 이어 붙인 뒤 같은 행은 하나만 남깁니다. 7행 중 2행이 합쳐져 결과 5행')).toBeInTheDocument()
  })

  it('쓰는 중이면 몇 번째 SELECT를 기다리는지', () => {
    show({ ...shape, complete: false, branches: [shape.branches[0], { sql: 'SELECT', complete: false }] }, none)
    expect(screen.getByText('MINUS: 2번째 SELECT를 마저 쓰면 결과를 합칩니다')).toBeInTheDocument()
  })

  it('다 쓰지 않은 것 같아도 DB가 판정했으면 그 오류를 보여 준다', () => {
    show({ ...shape, complete: false, branches: [shape.branches[0], { sql: 'SELECT', complete: false }] }, { ...none, result: { status: 'error', error: 'ORA-00936: missing expression' } })
    expect(screen.getByText('MINUS 오류: ORA-00936: missing expression')).toBeInTheDocument()
  })

  it('DB 오류는 그대로', () => {
    show(shape, { ...none, setop: { status: 'error', error: 'query block has incorrect number of result columns' } })
    expect(screen.getByText('MINUS 오류: query block has incorrect number of result columns')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: 분석 함수', () => {
  const output = {
    items: [
      { expr: 'o.ORDER_ID', label: 'ORDER_ID', computed: false },
      { expr: 'ROW_NUMBER() OVER (PARTITION BY o.CUSTOMER_ID ORDER BY o.ORDER_ID)', label: 'rn', computed: true },
    ],
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
    window: { label: 'rn', func: 'ROW_NUMBER', partition: ['o.CUSTOMER_ID'], order: [{ expr: 'o.ORDER_ID', dir: null, nulls: null }], frame: false, complete: true },
  }
  it('같은 파티션은 같은 색, 값은 전체 데이터로 계산했다고 알린다', () => {
    const windowed = ready({
      total: 7,
      partitions: 3,
      rows: [
        { values: [1001, 1], partition: ['C01'] },
        { values: [1004, 2], partition: ['C01'] },
        { values: [1002, 1], partition: ['C02'] },
      ],
    })
    show(select(table(ORDERS, 'o'), null, null, null, { output }), { ...none, base: ready(ordersSample), windowed })
    const rows = within(screen.getByRole('table', { name: '분석 함수 결과' })).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveClass('grp-0')
    expect(rows[1]).toHaveClass('grp-0')
    expect(rows[2]).toHaveClass('grp-1')
    expect(
      screen.getByText('ROW_NUMBER … OVER: 같은 o.CUSTOMER_ID끼리(파티션 3개) o.ORDER_ID 순서로 1부터 번호를 매깁니다. GROUP BY와 달리 행이 줄지 않습니다. 값은 전체 7행으로 DB가 계산했습니다'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: 'SELECT 결과' })).toBeNull()
  })
})

describe('ChangeCanvas: 분석 함수 설명', () => {
  const base = {
    items: [{ expr: 'SUM(o.ORDER_ID) OVER (PARTITION BY o.CUSTOMER_ID)', label: 'total', computed: true }],
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
  }
  const windowed = ready({ total: 3, partitions: 2, rows: [{ values: [5], partition: ['C01'] }] })
  it('정렬 방향을 함께 쓰고, 집계는 값을 계산한다고 쓴다', () => {
    const output = { ...base, window: { label: 'total', func: 'SUM', partition: ['o.CUSTOMER_ID'], order: [], frame: false, complete: true } }
    show(select(table(ORDERS, 'o'), null, null, null, { output }), { ...none, base: ready(ordersSample), windowed })
    expect(screen.getByText(/SUM 값을 파티션 전체로 계산합니다/)).toBeInTheDocument()
    const ranked = { ...base, window: { label: 'r', func: 'RANK', partition: [], order: [{ expr: 'o.ORDER_ID', dir: 'DESC' as const, nulls: 'LAST' as const }], frame: false, complete: true } }
    show(select(table(ORDERS, 'o'), null, null, null, { output: ranked }), { ...none, base: ready(ordersSample), windowed })
    expect(screen.getByText(/전체 행을 하나의 파티션으로 o\.ORDER_ID DESC NULLS LAST 순서로 순위를 매깁니다/)).toBeInTheDocument()
  })
})

describe('ChangeCanvas: ROLLUP과 WITH', () => {
  it('소계·총계 행을 표시한다', () => {
    const group: GroupShape = {
      keys: ['o.CUSTOMER_ID'],
      sets: { kind: 'ROLLUP', text: 'ROLLUP(o.CUSTOMER_ID)', groups: [[0], []] },
      aggregates: ['COUNT(*)'],
      having: null,
      complete: true,
      blocked: null,
      implicit: false,
      call: 'o',
      joinCall: null,
    }
    const grouped = ready({
      left: { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'] },
      right: null,
      keys: ['o.CUSTOMER_ID'],
      aggregates: ['COUNT(*)'],
      totalGroups: 3,
      groups: [
        { keys: ['C01'], values: [2], size: 2, keep: null, members: [], rolled: [false] },
        { keys: ['C02'], values: [1], size: 1, keep: null, members: [], rolled: [false] },
        { keys: [null], values: [3], size: 3, keep: null, members: [], rolled: [true] },
      ],
    })
    show(select(table(ORDERS, 'o'), null, null, null, { group }), { ...none, base: ready(ordersSample), grouped })
    const rows = within(screen.getByRole('table', { name: '그룹 결과' })).getAllByRole('row').slice(1)
    expect(rows[2]).toHaveClass('tone-total')
    expect(within(rows[2]).getByText('총계')).toBeInTheDocument()
    expect(screen.getByText(/ROLLUP: 앞 기준부터 차례로 하나씩 빼며 소계를 내고 마지막에 총계를 DB가 전체 데이터로 계산했습니다/)).toBeInTheDocument()
    // 대표 행은 그대로 남는다.
    expect(within(screen.getByRole('table', { name: 'ORDERS 대표 행' })).getAllByRole('row')).toHaveLength(4)
  })

  it('WITH 이름은 그 이름으로 그리고 먼저 실행했다고 알린다', () => {
    const W = 'WITH big AS (SELECT * FROM orders)'
    const big: Slot = { kind: 'table', table: { name: 'big', columns: [{ name: 'ORDER_ID', type: '' }] }, alias: null, subquery: 'SELECT * FROM big', cte: 'big' }
    const shape = { ...select(big), with: W } as QueryShape
    show(shape, {
      ...none,
      base: ready({ table: 'big', columns: ['ORDER_ID'], rows: [[1001]] }),
      subqueries: new Map([[subqueryKey(W, 'SELECT * FROM big'), ready({ columns: ['ORDER_ID'], rows: [[1001]], total: 4 })]]),
    })
    expect(screen.getByRole('table', { name: 'big 대표 행' })).toBeInTheDocument()
    expect(screen.getByText('WITH big: WITH에 정의한 쿼리를 DB가 먼저 실행한 결과(전체 4행)를 테이블처럼 씁니다')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: 최종 결과', () => {
  it('DB가 실행한 최종 결과가 늘 맨 끝에 보인다', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(ordersSample), result: ready({ columns: ['LVL', 'ORDER_ID'], rows: [[1, 1001], [2, 1002]], total: 7 }) })
    const final = screen.getByRole('table', { name: '최종 결과' })
    expect(within(final).getAllByRole('row')).toHaveLength(3)
    expect(screen.getByText('전체 7행 중 앞의 2행')).toBeInTheDocument()
  })

  it('큰 행 수는 쉼표로 끊어 보여 준다', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(ordersSample), result: ready({ columns: ['ORDER_ID'], rows: [[1], [2]], total: 150000 }) })
    expect(screen.getByText('전체 150,000행 중 앞의 2행')).toBeInTheDocument()
  })

  it('더 있으면 "50행까지 보기", 펼친 뒤에는 "6행만 보기"로 되돌림', async () => {
    const onResultRows = vi.fn()
    const s = { ...none, base: ready(ordersSample), result: ready({ columns: ['ORDER_ID'], rows: [[1], [2], [3], [4], [5], [6]], total: 90000 }) }
    const { rerender } = render(<ChangeCanvas shape={select(table(ORDERS, 'o'))} samples={s} connected onResultRows={onResultRows} />)
    await userEvent.click(screen.getByRole('button', { name: '50행까지 보기' }))
    expect(onResultRows).toHaveBeenLastCalledWith(50)
    const wide = { ...s, result: ready({ columns: ['ORDER_ID'], rows: Array.from({ length: 50 }, (_, i) => [i + 1]), total: 90000 }) }
    rerender(<ChangeCanvas shape={select(table(ORDERS, 'o'))} samples={wide} connected resultRows={50} onResultRows={onResultRows} />)
    expect(within(screen.getByRole('table', { name: '최종 결과' })).getAllByRole('row')).toHaveLength(51)
    expect(screen.getByText('전체 90,000행 중 앞의 50행')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '6행만 보기' }))
    expect(onResultRows).toHaveBeenLastCalledWith(null)
  })

  it('최종 결과 표만 data-final-result로 표시(자동 조합 테스트가 찾는다)', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(ordersSample), result: ready({ columns: ['ORDER_ID'], rows: [[1]], total: 1 }) })
    const marked = document.querySelectorAll('[data-final-result]')
    expect(marked).toHaveLength(1)
    expect(within(marked[0] as HTMLElement).getByRole('table')).toHaveAccessibleName('최종 결과')
  })

  it('6행 이하로 다 보이면 더 보기 버튼이 없다', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(ordersSample), result: ready({ columns: ['ORDER_ID'], rows: [[1], [2]], total: 2 }) })
    expect(screen.queryByRole('button', { name: '50행까지 보기' })).toBeNull()
  })

  it('SELECT로 시작하지 않는 조회와 집합 연산의 결과에도 더 보기', async () => {
    const onResultRows = vi.fn()
    const q = { state: 'query', keyword: 'PIVOT', with: null, result: { sql: 'PIVOT t ON g USING SUM(a)', complete: true, blocked: null } } as QueryShape
    render(<ChangeCanvas shape={q} samples={{ ...none, result: ready({ columns: ['A'], rows: [[1]], total: 1200 }) }} connected onResultRows={onResultRows} />)
    expect(screen.getByText('전체 1,200행 중 앞의 1행')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '50행까지 보기' }))
    expect(onResultRows).toHaveBeenLastCalledWith(50)
  })

  it('다 쓰지 않은 것 같은 문장도 DB가 판정했으면 그 오류나 결과를 보여 준다', () => {
    const q = { state: 'query', keyword: 'SELECT', with: null, result: { sql: 'SELECT 1 +', complete: false, blocked: null } } as QueryShape
    const { unmount } = render(<ChangeCanvas shape={q} samples={{ ...none, result: { status: 'error', error: 'ORA-00936: missing expression' } }} connected />)
    expect(screen.getByText('SQL 오류: ORA-00936: missing expression')).toBeInTheDocument()
    unmount()
    render(<ChangeCanvas shape={q} samples={{ ...none, result: ready({ columns: ['X'], rows: [[1]], total: 1 }) }} connected />)
    expect(screen.getByRole('table', { name: '최종 결과' })).toBeInTheDocument()
  })

  it('실행하지 않는 문장도 DB가 해석해 보고 거절하면 그 오류를 보여 준다', () => {
    const q = { state: 'query', keyword: 'SELECT', with: null, result: { sql: 'SELECT (INSERT INTO t VALUES (1))', complete: true, blocked: 'INSERT' } } as QueryShape
    render(<ChangeCanvas shape={q} samples={{ ...none, parsed: { status: 'error', error: '실행하면 DB가 오류를 냅니다: ORA-00936: missing expression' } }} connected />)
    expect(screen.getByText('실행하면 DB가 오류를 냅니다: ORA-00936: missing expression').className).toBe('live-error')
  })

  it('커밋된 데이터로 계산하는 동안은 결과 칸과 다를 수 있다고 알린다', () => {
    const q = { state: 'query', keyword: 'SELECT', with: null, result: { sql: 'SELECT 1', complete: true, blocked: null } } as QueryShape
    const { rerender } = render(<ChangeCanvas shape={q} samples={none} connected committedOnly />)
    const note = screen.getByText(/커밋하지 않은 변경이 있어 변화 칸은 커밋된 데이터로 계산합니다/)
    expect(note.textContent).toContain('결과 칸에는 커밋하지 않은 변경까지 보입니다')
    expect(note.className).toContain('live-info')
    rerender(<ChangeCanvas shape={q} samples={none} connected />)
    expect(screen.queryByText(/커밋된 데이터로 계산합니다/)).toBeNull()
  })

  it('최종 결과가 0행이면 왜 0행인지 진단을 보여 준다', () => {
    const q = { state: 'query', keyword: 'SELECT', with: null, result: { sql: 'SELECT 1', complete: true, blocked: null } } as QueryShape
    render(
      <ChangeCanvas
        shape={q}
        samples={none}
        connected
        diagnosis={{ status: 'ready', data: { steps: [{ label: 'ORDERS', rows: 0 }], conditions: [], hint: null } }}
      />,
    )
    expect(screen.getByRole('region', { name: '왜 0행인가요?' }).textContent).toContain('ORDERS 테이블에 행이 없습니다')
  })

  describe('행 추적', () => {
    const finalRows = ready({ columns: ['ORDER_ID'], rows: [[1], [2], [3]], total: 3 })
    const trace = (over: Partial<RowTrace> = {}): RowTrace => ({
      reason: null,
      available: true,
      selected: null,
      select: vi.fn(),
      row: null,
      grouped: false,
      load: null,
      ...over,
    })
    const open = (rowTrace: RowTrace) =>
      render(<ChangeCanvas shape={select(table(ORDERS, 'o'))} samples={{ ...none, base: ready(ordersSample), result: finalRows }} connected rowTrace={rowTrace} />)

    it('추적할 수 있으면 최종 결과 행을 누르라고 안내하고, 행을 누르면 그 위치를 알린다', async () => {
      const rowTrace = trace()
      open(rowTrace)
      expect(screen.getByText(/결과 행을 누르면 그 행이 어느 테이블의 어느 행에서 왔는지 보여 줍니다/)).toBeInTheDocument()
      await userEvent.click(within(screen.getByRole('table', { name: '최종 결과' })).getAllByRole('row')[2])
      expect(rowTrace.select).toHaveBeenCalledWith(1)
    })

    it('같은 행을 다시 누르면 놓는다', async () => {
      const rowTrace = trace({ selected: 1, row: [2], load: { status: 'loading' } })
      open(rowTrace)
      const row = within(screen.getByRole('table', { name: '최종 결과' })).getAllByRole('row')[2]
      expect(row.className).toContain('picked')
      expect(row).toHaveAttribute('aria-selected', 'true')
      await userEvent.click(row)
      expect(rowTrace.select).toHaveBeenCalledWith(null)
    })

    it('눌린 행이 있으면 출처 패널을 보여 준다', () => {
      open(
        trace({
          selected: 0,
          row: [1],
          load: { status: 'ready', data: { matches: 1, truncated: false, parts: [{ name: 'ORDERS', call: 'o', columns: ['ORDER_ID'], rows: [[1]], more: 0, padded: 0 }] } },
        }),
      )
      expect(screen.getByRole('region', { name: '행 추적' }).textContent).toContain('결과 1번째 행')
      expect(screen.getByRole('table', { name: 'ORDERS 출처 행' })).toBeInTheDocument()
    })

    it('추적할 수 없는 문장은 이유를 알리고 행을 누를 수 없다', async () => {
      const rowTrace = trace({ available: false, reason: 'ROLLUP·CUBE·GROUPING SETS의 소계·총계 행은 행 추적을 하지 않습니다' })
      open(rowTrace)
      expect(screen.getByText(/행 추적: ROLLUP·CUBE/)).toBeInTheDocument()
      await userEvent.click(within(screen.getByRole('table', { name: '최종 결과' })).getAllByRole('row')[1])
      expect(rowTrace.select).not.toHaveBeenCalled()
      expect(screen.queryByText(/결과 행을 누르면/)).toBeNull()
    })
  })

  it('틀린 쿼리는 DB 오류 문구', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(ordersSample), result: { status: 'error', error: 'ORA-00904: "NOPE": invalid identifier' } })
    expect(screen.getByText('SQL 오류: ORA-00904: "NOPE": invalid identifier')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: SELECT로 시작하지 않는 조회', () => {
  const q = (complete = true) => ({ state: 'query', keyword: 'PIVOT', with: null, result: { sql: 'PIVOT t ON g USING SUM(a)', complete, blocked: null } }) as QueryShape
  it('최종 결과 표가 바뀌고 틀리면 SQL 오류', () => {
    show(q(), { ...none, result: ready({ columns: ['0', '1'], rows: [[3, 4]], total: 1 }) })
    expect(within(screen.getByRole('table', { name: '최종 결과' })).getAllByRole('row')).toHaveLength(2)
    expect(screen.getByText('PIVOT: DB가 문장 전체를 실행한 결과입니다. 전체 1행')).toBeInTheDocument()
    show(q(), { ...none, result: { status: 'error', error: 'Parser Error' } })
    expect(screen.getByText('SQL 오류: Parser Error')).toBeInTheDocument()
    show(q(false), none)
    expect(screen.getByText('PIVOT 문장을 마저 쓰면 DB가 실행한 결과가 여기에 나타납니다')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: 계층 쿼리', () => {
  const H: HierarchyShape = { start: "o.STATUS = 'root'", connect: 'PRIOR o.ORDER_ID = o.CUSTOMER_ID', nocycle: false, complete: true, blocked: null, sql: 'SELECT LEVEL …' }
  const shape = (h = H) => ({ ...select(table(ORDERS, 'o')), hierarchy: h }) as QueryShape
  const rows = { columns: ['SQLP_LEVEL', 'ORDER_ID'], rows: [[1, 1001], [2, 1002], [3, 1004], [1, 1003]], total: 9 }

  it('단계만큼 들여 쓴 계층 결과와 시작·깊이 설명', () => {
    show(shape(), { ...none, base: ready(ordersSample), hierarchy: ready(rows), hierarchyStats: ready({ columns: ['N', 'D', 'R'], rows: [[9, 3, 2]], total: 1 }) })
    const t = screen.getByRole('table', { name: '계층 결과' })
    const cells = within(t).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))
    expect(cells).toEqual([['1', '1001'], ['2', '└ 1002'], ['3', '\u00a0\u00a0└ 1004'], ['1', '1003']])
    expect(screen.getByText("계층 쿼리: START WITH o.STATUS = 'root'에 맞는 2행에서 시작해, CONNECT BY PRIOR o.ORDER_ID = o.CUSTOMER_ID로 아래 단계를 차례로 붙입니다. 전체 9행, 가장 깊은 단계 3")).toBeInTheDocument()
    expect(screen.getByText('전체 9행 중 앞의 4행')).toBeInTheDocument()
  })

  it('START WITH가 없으면 모든 행이 시작 행, 쓰는 중이면 대기, 오류면 오류', () => {
    show(shape({ ...H, start: null }), { ...none, base: ready(ordersSample), hierarchy: ready(rows), hierarchyStats: ready({ columns: ['N', 'D', 'R'], rows: [[9, 3, 5]], total: 1 }) })
    expect(screen.getByText(/START WITH가 없어 모든 행\(5행\)이 1단계에서 시작합니다/)).toBeInTheDocument()
    show(shape({ ...H, complete: false }), { ...none, base: ready(ordersSample) })
    expect(screen.getByText('CONNECT BY 조건을 마저 쓰면 계층을 펼칩니다')).toBeInTheDocument()
    show(shape(), { ...none, base: ready(ordersSample), hierarchy: { status: 'error', error: 'ORA-01436: CONNECT BY loop in user data' } })
    expect(screen.getByText('계층 쿼리 오류: ORA-01436: CONNECT BY loop in user data')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: PIVOT', () => {
  it('펼치기 전 표와 무엇을 펼치는지', () => {
    show({ ...select(table(ORDERS, 'o')), pivot: { kind: 'PIVOT', aggregate: 'SUM(amount)', column: 'customer_id', values: "'C1' AS c1, 'C2' AS c2" } } as QueryShape, { ...none, base: ready(ordersSample) })
    expect(screen.getByText("PIVOT: customer_id 값('C1' AS c1, 'C2' AS c2)마다 컬럼을 하나씩 만들고 SUM(amount)로 채웁니다. 위 표가 펼치기 전, 최종 결과가 펼친 뒤입니다")).toBeInTheDocument()
    show({ ...select(table(ORDERS, 'o')), pivot: { kind: 'UNPIVOT', aggregate: 'v', column: 'k', values: 'amount, order_id' } } as QueryShape, { ...none, base: ready(ordersSample) })
    expect(screen.getByText('UNPIVOT: 컬럼 amount, order_id를 행으로 세워, 컬럼 이름은 k에, 값은 v에 담습니다. 위 표가 세우기 전, 최종 결과가 세운 뒤입니다')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: 구조를 바꾸는 문장', () => {
  const T = { kind: 'table', table: ORDERS, alias: null } as const
  const ddl = (over: Partial<DdlShape>): QueryShape =>
    ({
      state: 'ddl', kind: 'DROP', name: 'ORDERS', table: T, columns: [], asSelect: null, defaultValue: null, notNull: false,
      constraint: null, target: [], unique: false, sequence: null, complete: true, blocked: null, issue: null, ...over,
    }) as QueryShape
  const base = { ...none, base: ready(ordersSample) }
  const tones = (name: string) => rowsOf(name).map((r) => r.className.match(/tone-\w+/)?.[0])

  it('CREATE TABLE: 컬럼만 있는 빈 새 테이블, AS SELECT는 담길 행', () => {
    show(ddl({ kind: 'CREATE_TABLE', name: 'T_NEW', table: null, columns: [{ name: 'ID', type: 'NUMBER' }, { name: 'NAME', type: 'VARCHAR2(20)' }] }))
    const t = screen.getByRole('table', { name: 'T_NEW 새 테이블' })
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['ID', 'NAME'])
    expect(screen.getByText('CREATE TABLE: 컬럼 2개짜리 빈 테이블 T_NEW가 생깁니다')).toBeInTheDocument()
    show(ddl({ kind: 'CREATE_TABLE', name: 'BIG', table: null, asSelect: 'SELECT …' }), { ...none, result: ready({ columns: ['A'], rows: [[1], [2]], total: 9 }) })
    expect(tones('BIG 새 테이블')).toEqual(['tone-insert', 'tone-insert'])
    expect(screen.getByText('CREATE TABLE … AS SELECT: SELECT 결과 9행을 그대로 담은 새 테이블 BIG가 생깁니다')).toBeInTheDocument()
    show(ddl({ kind: 'CREATE_VIEW', name: 'V', table: null, asSelect: 'SELECT …' }), { ...none, result: ready({ columns: ['A'], rows: [[1]], total: 1 }) })
    expect(screen.getByText('CREATE VIEW: 데이터를 복사하지 않고, V를 부를 때마다 이 SELECT를 실행합니다(지금 1행)')).toBeInTheDocument()
  })

  it('DROP·TRUNCATE: 모든 행이 지워질 행으로', () => {
    show(ddl({ kind: 'TRUNCATE' }), base)
    expect(tones('ORDERS 지워질 행').every((t) => t === 'tone-delete')).toBe(true)
    expect(screen.getByText('TRUNCATE: 구조는 남기고 ORDERS의 모든 행을 지웁니다. 자동으로 커밋되어 ROLLBACK으로 되돌릴 수 없습니다')).toBeInTheDocument()
    show(ddl({ kind: 'DROP' }), base)
    expect(screen.getByText('DROP TABLE: ORDERS 테이블이 구조·데이터와 함께 사라집니다. 오라클은 PURGE를 쓰지 않았다면 FLASHBACK TABLE로 되살릴 수 있습니다')).toBeInTheDocument()
  })

  it('ADD 컬럼: 기존 행에 들어갈 값, DEFAULT 없는 NOT NULL은 오류', () => {
    const add = { table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'], rows: [[1, 'C1'], [2, 'C2']], value: 'none', total: 7 }
    show(ddl({ kind: 'ADD_COLUMN', columns: [{ name: 'MEMO', type: 'VARCHAR2(9)' }], defaultValue: "'none'" }), { ...base, ddl: ready(add) })
    const t = screen.getByRole('table', { name: 'ORDERS 새 컬럼' })
    expect(within(t).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['ORDER_ID', 'CUSTOMER_ID', 'MEMO'])
    expect(screen.getByText("ADD MEMO: 기존 7행의 새 컬럼은 DEFAULT 'none' 값(none)으로 채워집니다")).toBeInTheDocument()
    show(ddl({ kind: 'ADD_COLUMN', columns: [{ name: 'MEMO', type: 'NUMBER' }], notNull: true }), { ...base, ddl: ready({ ...add, value: null }) })
    expect(screen.getByText('기존 행이 7개 있어 DEFAULT 없이 NOT NULL 컬럼을 추가하면 DB가 오류를 냅니다')).toBeInTheDocument()
  })

  it('제약: 어기는 행은 빨갛게, 모두 지키면 추가된다고', () => {
    const c = (violating: number) => ({ table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'], rows: violating ? [[2, 'C2'], [2, 'C9']] : [], violating, total: 7 })
    const pk = ddl({ kind: 'CONSTRAINT', constraint: { kind: 'PRIMARY', columns: ['ORDER_ID'], check: null, refTable: null, refColumns: [] } })
    show(pk, { ...base, ddl: ready(c(2)) })
    expect(tones('ORDERS 제약을 어기는 행')).toEqual(['tone-delete', 'tone-delete'])
    expect(screen.getByText('PRIMARY KEY (ORDER_ID): 7행 중 2행이 어겨 DB가 제약을 추가하지 않습니다(빨간 행)')).toBeInTheDocument()
    show(pk, { ...base, ddl: ready(c(0)) })
    expect(screen.getByText('PRIMARY KEY (ORDER_ID): 7행 모두 지켜 제약이 추가됩니다')).toBeInTheDocument()
  })

  it('이름 바꾸기·인덱스·시퀀스·트랜잭션', () => {
    show(ddl({ kind: 'RENAME', name: 'O2' }), base)
    expect(screen.getByRole('table', { name: 'O2 대표 행' })).toBeInTheDocument()
    expect(screen.getByText('이름이 ORDERS에서 O2로 바뀝니다. 데이터는 그대로입니다')).toBeInTheDocument()
    show(ddl({ kind: 'INDEX', name: 'IX', target: ['CUSTOMER_ID'] }), base)
    expect(screen.getByText('INDEX IX: CUSTOMER_ID 값으로 행을 빨리 찾는 목차를 만듭니다. 데이터는 그대로입니다')).toBeInTheDocument()
    show(ddl({ kind: 'SEQUENCE', name: 'SEQ', table: null, sequence: { start: 100, step: 10 } }))
    expect(rowsOf('SEQ NEXTVAL').map(cells)).toEqual([['1', '100'], ['2', '110'], ['3', '120'], ['4', '130'], ['5', '140']])
    show(ddl({ kind: 'TX', name: 'ROLLBACK', table: null, target: ['SP1'] }))
    expect(screen.getByText('ROLLBACK TO SP1: 세이브포인트 SP1 뒤의 변경만 되돌립니다')).toBeInTheDocument()
  })

  it('쓰는 중·이름 문제', () => {
    show(ddl({ kind: 'ADD_COLUMN', complete: false }))
    expect(screen.getByText('ALTER TABLE 입력 중')).toBeInTheDocument()
    show(ddl({ kind: 'DROP_COLUMN', target: ['NOPE'], issue: 'ORDERS에 NOPE 컬럼이 없습니다' }), base)
    expect(screen.getByText('ORDERS에 NOPE 컬럼이 없습니다')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: MERGE·INSERT ALL', () => {
  const T = { kind: 'table', table: ORDERS, alias: null } as const
  it('MERGE: 바뀌는 행은 이전 → 이후, 지워지는 행은 빨갛게, 새 행은 초록으로', () => {
    const merge = {
      state: 'merge', target: T, targetAlias: 't', source: 'customers', sourceSubquery: null, sourceAlias: 's', on: 't.a = s.a',
      sets: [{ column: 'CUSTOMER_ID', expr: 's.x' }], updateWhere: null, deleteWhere: "t.CUSTOMER_ID = 'D'", insertColumns: [], insertValues: ['1', "'N'"], insertWhere: null, complete: true, blocked: null,
    } as QueryShape
    show(merge, {
      ...none,
      base: ready(ordersSample),
      change: ready({
        table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'], before: [[1, 'A'], [2, 'B']], after: [[1, 'X'], [2, 'D']], deleted: [false, true], changed: ['CUSTOMER_ID'],
        updatedTotal: 2, deletedTotal: 1, inserted: [[9, 'N']], omitted: [], insertedTotal: 4, duplicateTargets: 0,
      }),
    })
    const rows = rowsOf('ORDERS MERGE 결과')
    expect(rows.map(cells)).toEqual([['1', 'A → X'], ['2', 'B → D'], ['9', 'N']])
    expect(rows.map((r) => r.className.match(/tone-\w+/)?.[0])).toEqual(['tone-change', 'tone-delete', 'tone-insert'])
    expect(screen.getByText('MERGE: 짝이 맞는 2행은 바뀌고(그중 1행은 DELETE WHERE로 지워짐), 짝이 없는 4행은 새로 들어갑니다. 실행 버튼을 눌러야 실제로 반영됩니다')).toBeInTheDocument()
  })

  it('MERGE: 대상 한 행에 원본 여러 행이 짝지어지면 DB가 거부한다고', () => {
    const merge = {
      state: 'merge', target: T, targetAlias: 't', source: 'customers', sourceSubquery: null, sourceAlias: 's', on: 't.a = s.a',
      sets: [{ column: 'CUSTOMER_ID', expr: 's.x' }], updateWhere: null, deleteWhere: null, insertColumns: [], insertValues: [], insertWhere: null, complete: true, blocked: null,
    } as QueryShape
    show(merge, { ...none, change: ready({ table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'], before: [[1, 'A']], after: [[1, 'X']], deleted: null, changed: ['CUSTOMER_ID'], updatedTotal: 3, deletedTotal: null, inserted: [], omitted: [], insertedTotal: 0, duplicateTargets: 2 }) })
    expect(screen.getByText('원본의 여러 행과 짝이 맞는 ORDERS 행이 2행 있어, 어느 값으로 바꿀지 정할 수 없으므로 DB가 MERGE를 거부합니다(오라클 ORA-30926). ON 조건이 대상 한 행에 원본 한 행만 맞도록 고치세요')).toBeInTheDocument()
  })

  it('INSERT FIRST: INTO마다 들어갈 행과 조건', () => {
    const multi = { state: 'insertMulti', mode: 'FIRST', select: 'SELECT …', branches: [{ when: 'a > 1', else: false, table: T, columns: [], values: [] }, { when: null, else: true, table: T, columns: [], values: [] }], complete: true, blocked: null } as QueryShape
    show(multi, {
      ...none,
      change: ready({ sourceTotal: 5, branches: [{ table: 'ORDERS', columns: ['ORDER_ID'], rows: [[1], [2]], omitted: [], total: 2 }, { table: 'ORDERS', columns: ['ORDER_ID'], rows: [[3]], omitted: [], total: 3 }] }),
    })
    expect(screen.getByRole('table', { name: 'ORDERS WHEN a > 1' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'ORDERS ELSE' })).toBeInTheDocument()
    expect(screen.getByText('INSERT FIRST: SELECT 결과 5행을 처음 맞는 WHEN 하나에만 넣습니다 — ORDERS 2행, ORDERS 3행. 실행 버튼을 눌러야 실제로 반영됩니다')).toBeInTheDocument()
  })
})

describe('ChangeCanvas: 되돌리며 미리보기 (나)', () => {
  const dml = { state: 'dml', kind: 'DELETE', table: { kind: 'table', table: ORDERS, alias: null }, call: 'ORDERS', where: null, sets: [], columns: [], values: [], select: null, complete: true, blocked: null } as QueryShape
  const draw = (shape: QueryShape, statement: string) =>
    render(<ChangeCanvas shape={shape} samples={none} connected statement={statement} tables={[ORDERS, CUSTOMERS]} />)
  const result = {
    updateCount: 2,
    output: ['done'],
    tables: [{ table: 'ORDERS', columns: ['ORDER_ID', 'CUSTOMER_ID'], added: [[1, 'X']], removed: [[1, 'C01'], [2, 'C02']], addedCount: 1, removedCount: 2, beforeTotal: 3, afterTotal: 2, exact: true }],
  }
  beforeEach(() => {
    vi.mocked(api.rehearse).mockReset()
  })

  it('버튼을 누르면 실제로 실행해 본 뒤 되돌리고, 늘어난·줄어든 행을 보여 준다', async () => {
    vi.mocked(api.rehearse).mockResolvedValue(result)
    draw(dml, 'DELETE FROM orders')
    await userEvent.click(screen.getByRole('button', { name: '되돌리며 미리보기' }))
    expect(api.rehearse).toHaveBeenCalledWith('DELETE FROM orders', ['ORDERS'])
    await waitFor(() => expect(screen.getByRole('table', { name: 'ORDERS 늘어난 행' })).toBeInTheDocument())
    expect(screen.getByRole('table', { name: 'ORDERS 줄어든 행' })).toBeInTheDocument()
    expect(screen.getByText('실제로 실행해 본 결과(모두 되돌렸습니다): ORDERS 3행 → 2행, 1행이 늘고 2행이 줄었습니다. 값이 바뀐 행은 줄어든 행(이전)과 늘어난 행(이후)에 함께 보입니다')).toBeInTheDocument()
    expect(screen.getByText('DBMS_OUTPUT: done')).toBeInTheDocument()
  })

  it('PL/SQL·프로시저 호출은 위험을 알리고 한 번 더 확인한 뒤 실행, 문장에 나온 테이블을 지켜본다', async () => {
    vi.mocked(api.rehearse).mockResolvedValue({ ...result, tables: [] })
    draw({ state: 'other', keyword: 'BEGIN' }, 'BEGIN UPDATE customers SET name = 1; proc_x; END;')
    await userEvent.click(screen.getByRole('button', { name: '되돌리며 미리보기' }))
    expect(api.rehearse).not.toHaveBeenCalled()
    expect(screen.getByText(/부른 프로그램이 COMMIT·ROLLBACK을 하려 하면 오라클이 막고 미리보기를 멈춥니다\(남는 것 없음\)\. 시퀀스 값\(NEXTVAL\)은 되돌려지지 않습니다/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '실행하고 되돌리기' }))
    expect(api.rehearse).toHaveBeenCalledWith('BEGIN UPDATE customers SET name = 1; proc_x; END;', ['CUSTOMERS'])
  })

  it('DDL은 되돌릴 수 없어 버튼을 끄고 이유를, 오류는 그대로', async () => {
    const ddl = { state: 'ddl', kind: 'TRUNCATE', name: 'ORDERS', table: null, columns: [], asSelect: null, defaultValue: null, notNull: false, constraint: null, target: [], unique: false, sequence: null, complete: true, blocked: null, issue: null } as QueryShape
    draw(ddl, 'TRUNCATE TABLE orders')
    expect(screen.getByRole('button', { name: '되돌리며 미리보기' })).toBeDisabled()
    expect(screen.getByText('구조를 바꾸는 문장은 실행하는 순간 자동으로 커밋되어 되돌리며 미리보기를 할 수 없습니다')).toBeInTheDocument()
    vi.mocked(api.rehearse).mockRejectedValue(new Error('ORA-02292: integrity constraint violated'))
    draw(dml, 'DELETE FROM orders')
    await userEvent.click(screen.getAllByRole('button', { name: '되돌리며 미리보기' }).at(-1)!)
    await waitFor(() => expect(screen.getByText('되돌리며 미리보기 오류: ORA-02292: integrity constraint violated')).toBeInTheDocument())
  })

  it('커서가 PL/SQL 블록 안 어디에 있든 블록 전체를 대상으로', async () => {
    vi.mocked(api.rehearse).mockResolvedValue({ ...result, tables: [] })
    render(<ChangeCanvas shape={{ state: 'other', keyword: 'PROC_X' }} samples={none} connected statement="BEGIN proc_x; END;" plsql tables={[ORDERS]} />)
    await userEvent.click(screen.getByRole('button', { name: '되돌리며 미리보기' }))
    await userEvent.click(screen.getByRole('button', { name: '실행하고 되돌리기' }))
    expect(api.rehearse).toHaveBeenCalledWith('BEGIN proc_x; END;', [])
  })

  it('SELECT에는 버튼이 없다', () => {
    draw(select(table(ORDERS, 'o')), 'SELECT * FROM orders')
    expect(screen.queryByRole('button', { name: '되돌리며 미리보기' })).not.toBeInTheDocument()
  })
})

describe('ChangeCanvas: 큰 테이블을 1,000행씩 나눠 보기', () => {
  const chunkSample = (index: number, total: number | null) => ({
    ...ordersSample,
    rows: Array.from({ length: 1000 }, (_, i) => [String(index * 1000 + i + 1), 'C01']),
    chunk: { index, size: 1000, total },
  })

  it('표 안에 현재·전체 페이지와 넘기는 버튼, 보이는 행만 그린다', async () => {
    const onChunk = vi.fn()
    render(<ChangeCanvas shape={select(table(ORDERS, 'o'))} samples={{ ...none, base: ready(chunkSample(0, 30_000)) }} connected onChunk={onChunk} />)
    const pager = screen.getByRole('navigation', { name: 'ORDERS 구간' })
    expect(within(pager).getByText('1 / 30')).toBeInTheDocument()
    expect(within(pager).getByRole('button', { name: '이전 구간' })).toBeDisabled()
    await userEvent.click(within(pager).getByRole('button', { name: '다음 구간' }))
    expect(onChunk).toHaveBeenCalledWith(1)
    expect(screen.getByText('전체로 계산하면 정해 둔 시간을 넘겨, ORDERS를 1,000행씩 나눠 계산합니다: 지금 1~1,000행 (전체 30,000행). 위 숫자와 그룹은 이 구간의 값입니다')).toBeInTheDocument()
    const drawn = within(screen.getByRole('table', { name: 'ORDERS 대표 행' })).getAllByRole('row').length
    expect(drawn).toBeLessThan(120)
  })

  it('마지막 구간에서는 다음이 꺼지고, 전체 행 수를 못 세면 ?', () => {
    render(<ChangeCanvas shape={select(table(ORDERS, 'o'))} samples={{ ...none, base: ready(chunkSample(29, 30_000)) }} connected onChunk={() => {}} />)
    expect(screen.getByRole('button', { name: '다음 구간' })).toBeDisabled()
    render(<ChangeCanvas shape={select(table(ORDERS, 'o'))} samples={{ ...none, base: ready(chunkSample(2, null)) }} connected onChunk={() => {}} />)
    expect(screen.getByText('3 / ?')).toBeInTheDocument()
  })

  it('최종 결과도 구간으로 계산했으면 어느 구간인지 쓴다', () => {
    const result = ready({ columns: ['CUSTOMER_ID', 'N'], rows: [['C01', 2]], total: 1, chunk: { index: 1, size: 1000, total: 30_000 } })
    show(select(table(ORDERS, 'o')), { ...none, base: ready(chunkSample(1, 30_000)), result })
    const box = screen.getByRole('table', { name: '최종 결과' }).closest('.live-table') as HTMLElement
    expect(within(box).getByText('ORDERS 1,001~2,000행 구간으로 계산 · 1행')).toBeInTheDocument()
    expect(screen.getByText(/위 숫자·그룹과 최종 결과는 이 구간의 값입니다$/)).toBeInTheDocument()
  })

  it('구간으로도 시간을 넘기면 그렇게 알린다', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(chunkSample(0, 30_000)), result: { status: 'error', error: '정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다', timeout: true } })
    expect(screen.getByText('최종 결과: 이 구간으로도 정해 둔 시간 안에 끝나지 않아 여기서는 보여 주지 않습니다. 실행 버튼으로 결과 칸에서 확인하세요')).toBeInTheDocument()
  })

  it('최종 결과가 시간을 넘기면 SQL 오류가 아니라 실행 버튼 안내', () => {
    show(select(table(ORDERS, 'o')), { ...none, base: ready(ordersSample), result: { status: 'error', error: '정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다', timeout: true } })
    expect(screen.queryByText(/^SQL 오류/)).not.toBeInTheDocument()
    expect(screen.getByText('최종 결과: 전체 데이터로는 정해 둔 시간 안에 끝나지 않아 여기서는 보여 주지 않습니다. 실행 버튼으로 결과 칸에서 확인하세요')).toBeInTheDocument()
  })
})
