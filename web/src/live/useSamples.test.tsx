import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import type { TableInfo } from '../api'
import type { DmlShape, GroupShape, LimitShape, OrderShape, OutputShape, QueryShape } from './queryShape'
import type { DdlShape } from './ddl'
import { derivedColumns, subqueriesToRun, useSamples, useSubqueries, SAMPLE_DELAY_MS, JUDGE_DELAY_MS } from './useSamples'

vi.mock('../api')

const t = (name: string, ...cols: string[]): TableInfo => ({ name, columns: cols.map((c) => ({ name: c, type: 'VARCHAR' })) })
const ORDERS = t('ORDERS', 'ORDER_ID', 'CUSTOMER_ID')
const CUSTOMERS = t('CUSTOMERS', 'CUSTOMER_ID', 'NAME')

const only = (table: TableInfo): QueryShape => ({
  state: 'select',
  with: null,
  result: null,
  base: { kind: 'table', table, alias: null },
  baseCall: null,
  prior: [],
  join: null,
  where: null,
  order: null,
  picked: null,
  group: null,
  output: null,
  distinct: false,
  limit: null,
  note: null,
})
const joined: QueryShape = {
  state: 'select',
  with: null,
  result: null,
  base: { kind: 'table', table: ORDERS, alias: 'o' },
  baseCall: 'o',
  prior: [],
  join: {
    kind: 'LEFT',
    how: 'ON',
    table: { kind: 'table', table: CUSTOMERS, alias: 'c' },
    call: 'c',
    on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' },
    cond: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
    cross: false,
    using: [],
    issue: null,
  },
  where: null,
  order: null,
  picked: null,
  group: null,
  output: null,
  distinct: false,
  limit: null,
  note: null,
}
const sample = (table: string) => ({ table, columns: ['A'], rows: [[1]] })

/** 대기 중인 Promise를 모두 처리한다. */
const flush = () => act(async () => {})

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  vi.mocked(api.sampleTable).mockImplementation(async (name) => sample(name))
})
afterEach(() => vi.useRealTimers())

describe('useSamples', () => {
  it('waits for typing to pause before asking the server', async () => {
    const { result } = renderHook(() => useSamples(only(ORDERS), true, 0))
    expect(result.current.base.status).toBe('loading')
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS - 10))
    expect(api.sampleTable).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(10))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledTimes(1)
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS')
    expect(result.current.base).toEqual({ status: 'ready', data: sample('ORDERS') })
  })

  it('only asks for what is on screen after quick typing', async () => {
    const { rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: only(ORDERS) } })
    act(() => vi.advanceTimersByTime(50))
    rerender({ shape: only(CUSTOMERS) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledTimes(1)
    expect(api.sampleTable).toHaveBeenCalledWith('CUSTOMERS')
  })

  it('reuses samples it already has', async () => {
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: only(ORDERS) } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    rerender({ shape: only(CUSTOMERS) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    rerender({ shape: only(ORDERS) })
    expect(result.current.base.status).toBe('ready')
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledTimes(2)
  })

  it('a late answer for an old table does not replace the current one', async () => {
    let finishOld: (v: api.TableSample) => void = () => {}
    vi.mocked(api.sampleTable).mockImplementationOnce(() => new Promise((r) => (finishOld = r)))
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: only(ORDERS) } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    rerender({ shape: only(CUSTOMERS) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    await act(async () => finishOld(sample('ORDERS')))
    expect(result.current.base).toEqual({ status: 'ready', data: sample('CUSTOMERS') })
  })

  it('fetches both tables and the join once the ON condition is complete', async () => {
    const join = { left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] }
    vi.mocked(api.sampleJoin).mockResolvedValue(join)
    const { result } = renderHook(() => useSamples(joined, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledWith({ left: 'ORDERS', leftAlias: 'o', right: 'CUSTOMERS', rightAlias: 'c', on: 'o.CUSTOMER_ID = c.CUSTOMER_ID' })
    expect(result.current.join).toEqual({ status: 'ready', data: join })
    expect(result.current.right).toEqual({ status: 'ready', data: sample('CUSTOMERS') })
  })

  it('reports errors with the server message', async () => {
    vi.mocked(api.sampleJoin).mockRejectedValue(new Error('Data conversion error'))
    const { result } = renderHook(() => useSamples(joined, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.join).toEqual({ status: 'error', error: 'Data conversion error' })
  })

  it('asks again when the data may have changed', async () => {
    const { rerender } = renderHook(({ version }) => useSamples(only(ORDERS), true, version), { initialProps: { version: 0 } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    rerender({ version: 1 })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledTimes(2)
  })

  it('does nothing while disconnected', async () => {
    const { result } = renderHook(() => useSamples(only(ORDERS), false, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).not.toHaveBeenCalled()
    expect(result.current.base.status).toBe('idle')
  })

  it('asks the database to judge the rows once a WHERE condition looks finished', async () => {
    vi.mocked(api.sampleTable).mockImplementation(async (name, filter) => ({ ...sample(name), keep: filter ? [true] : null }))
    const whereShape = (text: string, complete: boolean): QueryShape => ({
      ...only(ORDERS),
      where: { text, complete, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] },
    } as QueryShape)
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), {
      initialProps: { shape: whereShape('o.ORDER_ID >', false) },
    })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.filtered.status).toBe('idle')
    rerender({ shape: whereShape('o.ORDER_ID > 1', true) })
    expect(result.current.filtered.status).toBe('loading')
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', { where: 'o.ORDER_ID > 1', alias: 'o' })
    expect(result.current.filtered).toEqual({ status: 'ready', data: { ...sample('ORDERS'), keep: [true] } })
  })

  it('judges the joined rows when the join is complete, and waits for ON otherwise', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    const withWhere = (shape: QueryShape): QueryShape =>
      ({ ...shape, where: { text: "c.NAME = 'a'", complete: true, blocked: null, unsupported: null, baseCall: 'o', joinCall: 'c', subqueries: [] } }) as QueryShape
    const pending = withWhere({ ...joined, join: { ...(joined as { join: object }).join, on: null, cond: null } } as QueryShape)
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: pending } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.filtered.status).toBe('idle')
    rerender({ shape: withWhere(joined) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledWith({
      left: 'ORDERS',
      right: 'CUSTOMERS',
      on: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
      where: "c.NAME = 'a'",
      leftAlias: 'o',
      rightAlias: 'c',
    })
    expect(result.current.filtered.status).toBe('ready')
  })

  it('never sends a condition that could change data', async () => {
    const blocked = { ...only(ORDERS), where: { text: 'seq.NEXTVAL > 0', complete: true, blocked: 'NEXTVAL', unsupported: null, baseCall: null, joinCall: null, subqueries: [] } } as QueryShape
    const { result } = renderHook(() => useSamples(blocked, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledTimes(1)
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS')
    expect(result.current.filtered.status).toBe('idle')
  })

  const orderShape = (items: OrderShape['items'], complete = true, extra: Partial<OrderShape> = {}): OrderShape => ({
    text: items.map((x) => x.expr).join(', '),
    items,
    complete,
    blocked: null,
    issue: null,
    call: 'o',
    joinCall: null,
    ...extra,
  })

  it('asks the database to rank the rows once ORDER BY looks finished', async () => {
    const ordered = (o: OrderShape): QueryShape => ({ ...only(ORDERS), order: o }) as QueryShape
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), {
      initialProps: { shape: ordered(orderShape([], false)) },
    })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.filtered.status).toBe('idle')
    rerender({ shape: ordered(orderShape([{ expr: 'o.ORDER_ID', dir: 'DESC', nulls: null }])) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', { alias: 'o', orderBy: [{ expr: 'o.ORDER_ID', dir: 'DESC', nulls: null }] })
    expect(result.current.filtered.status).toBe('ready')
  })

  it('ORDER BY 위치 번호를 정하지 못했으면(unresolved) 대표 행 순위로 묻지 않는다', async () => {
    const shape = { ...only(ORDERS), order: { ...orderShape([{ expr: '', dir: null, nulls: null }]), unresolved: true } } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.filtered.status).toBe('idle')
    expect(vi.mocked(api.sampleTable).mock.calls.every((c) => !(c[1] as { orderBy?: unknown } | undefined)?.orderBy)).toBe(true)
  })

  it('sends WHERE and ORDER BY together, and only the finished one when the other is still being typed', async () => {
    const both = (whereDone: boolean): QueryShape =>
      ({
        ...only(ORDERS),
        where: { text: whereDone ? 'o.ORDER_ID > 1' : 'o.ORDER_ID >', complete: whereDone, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] },
        order: orderShape([{ expr: 'o.ORDER_ID', dir: null, nulls: null }]),
      }) as QueryShape
    const { rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: both(false) } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', { alias: 'o', orderBy: [{ expr: 'o.ORDER_ID', dir: null, nulls: null }] })
    rerender({ shape: both(true) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', {
      where: 'o.ORDER_ID > 1',
      alias: 'o',
      orderBy: [{ expr: 'o.ORDER_ID', dir: null, nulls: null }],
    })
  })

  it('ranks joined rows with the ORDER BY and the aliases', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    const shape = { ...joined, order: orderShape([{ expr: 'c.NAME', dir: null, nulls: 'FIRST' }], true, { joinCall: 'c' }) } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledWith({
      left: 'ORDERS',
      right: 'CUSTOMERS',
      on: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
      leftAlias: 'o',
      rightAlias: 'c',
      orderBy: [{ expr: 'c.NAME', dir: null, nulls: 'FIRST' }],
    })
  })

  it('never sends an ORDER BY that could change data or that has a problem', async () => {
    for (const o of [
      orderShape([{ expr: 'seq.NEXTVAL', dir: null, nulls: null }], true, { blocked: 'NEXTVAL' }),
      orderShape([], false, { issue: 'ORDER BY 3: SELECT에 3번째 항목이 없습니다' }),
    ]) {
      vi.mocked(api.sampleTable).mockClear()
      const { result, unmount } = renderHook(() => useSamples({ ...only(ORDERS), order: o } as QueryShape, true, 0))
      act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
      await flush()
      expect(api.sampleTable).toHaveBeenCalledTimes(1)
      expect(result.current.filtered.status).toBe('idle')
      unmount()
    }
  })

  const groupShape = (extra: Partial<GroupShape> = {}): GroupShape => ({
    keys: ['o.CUSTOMER_ID'],
    sets: null,
    aggregates: ['COUNT(*)'],
    having: null,
    complete: true,
    blocked: null,
    implicit: false,
    call: 'o',
    joinCall: null,
    ...extra,
  })
  const emptyGroup = { left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] }

  it('asks for groups once GROUP BY looks finished', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue(emptyGroup)
    const grouped = (g: GroupShape): QueryShape => ({ ...only(ORDERS), group: g }) as QueryShape
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), {
      initialProps: { shape: grouped(groupShape({ complete: false })) },
    })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).not.toHaveBeenCalled()
    expect(result.current.grouped.status).toBe('idle')
    rerender({ shape: grouped(groupShape()) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith({ left: 'ORDERS', leftAlias: 'o', groupBy: ['o.CUSTOMER_ID'], aggregates: ['COUNT(*)'] })
    expect(result.current.grouped).toEqual({ status: 'ready', data: emptyGroup })
  })

  it('sends WHERE, a finished HAVING and ORDER BY with the groups, and waits for an unfinished WHERE', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue(emptyGroup)
    const shape = (whereDone: boolean): QueryShape =>
      ({
        ...only(ORDERS),
        where: { text: 'o.ORDER_ID > 1', complete: whereDone, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] },
        order: { text: 'COUNT(*) DESC', items: [{ expr: 'COUNT(*)', dir: 'DESC', nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null },
        group: groupShape({ having: { text: 'COUNT(*) > 1', complete: true, blocked: null } }),
      }) as QueryShape
    const { rerender } = renderHook(({ s }) => useSamples(s, true, 0), { initialProps: { s: shape(false) } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).not.toHaveBeenCalled()
    rerender({ s: shape(true) })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith({
      left: 'ORDERS',
      leftAlias: 'o',
      where: 'o.ORDER_ID > 1',
      groupBy: ['o.CUSTOMER_ID'],
      aggregates: ['COUNT(*)'],
      having: 'COUNT(*) > 1',
      orderBy: [{ expr: 'COUNT(*)', dir: 'DESC', nulls: null }],
    })
  })

  it('leaves out an unfinished HAVING and groups over a finished join', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    vi.mocked(api.sampleGroup).mockResolvedValue(emptyGroup)
    const shape = {
      ...joined,
      group: groupShape({ keys: ['c.NAME'], joinCall: 'c', having: { text: 'COUNT(*) >', complete: false, blocked: null } }),
    } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith({
      left: 'ORDERS',
      right: 'CUSTOMERS',
      on: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
      joinKind: 'LEFT',
      leftAlias: 'o',
      rightAlias: 'c',
      groupBy: ['c.NAME'],
      aggregates: ['COUNT(*)'],
    })
  })

  it('never sends a GROUP BY that could change data', async () => {
    const { result } = renderHook(() => useSamples({ ...only(ORDERS), group: groupShape({ blocked: 'NEXTVAL' }) } as QueryShape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).not.toHaveBeenCalled()
    expect(result.current.grouped.status).toBe('idle')
  })

  it('with GROUP BY the ORDER BY belongs to the groups, so rows are not ranked by it', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue(emptyGroup)
    const shape = {
      ...only(ORDERS),
      order: { text: 'COUNT(*) DESC', items: [{ expr: 'COUNT(*)', dir: 'DESC', nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null },
      group: groupShape(),
    } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(vi.mocked(api.sampleTable).mock.calls.every((c) => c.length === 1)).toBe(true)
    expect(result.current.filtered.status).toBe('idle')
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ expr: 'COUNT(*)', dir: 'DESC', nulls: null }] }))
  })

  const dmlShape = (extra: Partial<DmlShape> = {}): DmlShape => ({
    state: 'dml',
    kind: 'UPDATE',
    table: { kind: 'table', table: ORDERS, alias: 'o' },
    call: 'o',
    where: { text: 'o.ORDER_ID = 1', complete: true, blocked: null },
    sets: [{ column: 'CUSTOMER_ID', expr: "'C99'" }],
    columns: [],
    values: [],
    select: null,
    complete: true,
    blocked: null,
    ...extra,
  })
  const emptyPreview = { kind: 'UPDATE', table: 'ORDERS', columns: [], before: [], after: [], changed: [], omitted: [], total: 0, whole: false }

  it('previews a data change once the statement looks finished, without running it', async () => {
    vi.mocked(api.previewDml).mockResolvedValue(emptyPreview)
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: dmlShape({ complete: false }) as QueryShape } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.previewDml).not.toHaveBeenCalled()
    expect(result.current.preview.status).toBe('idle')
    rerender({ shape: dmlShape() })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.previewDml).toHaveBeenCalledWith({
      kind: 'UPDATE',
      table: 'ORDERS',
      alias: 'o',
      where: 'o.ORDER_ID = 1',
      sets: [{ column: 'CUSTOMER_ID', expr: "'C99'" }],
    })
    expect(result.current.preview).toEqual({ status: 'ready', data: emptyPreview })
    expect(api.runQuery).not.toHaveBeenCalled()
  })

  it('쓴 문장 그대로(sql)도 보내 DB가 실행하지 않고 해석만 해 보게 한다', async () => {
    vi.mocked(api.previewDml).mockResolvedValue(emptyPreview)
    renderHook(() => useSamples(dmlShape({ sql: "UPDATE orders o SET customer_id = 'C99' WHERE o.order_id = 1" }), true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.previewDml).toHaveBeenCalledWith(expect.objectContaining({ sql: "UPDATE orders o SET customer_id = 'C99' WHERE o.order_id = 1" }))
  })

  it('sends INSERT values or its SELECT, and never a blocked change', async () => {
    vi.mocked(api.previewDml).mockResolvedValue(emptyPreview)
    renderHook(() =>
      useSamples(dmlShape({ kind: 'INSERT', where: null, sets: [], columns: ['ORDER_ID'], values: [['1'], ['2']] }), true, 0),
    )
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.previewDml).toHaveBeenCalledWith({ kind: 'INSERT', table: 'ORDERS', alias: 'o', columns: ['ORDER_ID'], values: [['1'], ['2']] })
    vi.mocked(api.previewDml).mockClear()
    const { result } = renderHook(() => useSamples(dmlShape({ blocked: 'NEXTVAL' }), true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.previewDml).not.toHaveBeenCalled()
    expect(result.current.preview.status).toBe('idle')
  })

  const out = (items: [string, boolean][], more: Partial<OutputShape> = {}): OutputShape => ({
    items: items.map(([expr, computed]) => ({ expr, label: expr, computed })),
    complete: true,
    blocked: null,
    unsupported: null,
    call: 'o',
    joinCall: null,
    scalarSubquery: false,
    window: null,
    ...more,
  })
  const withOutput = (output: OutputShape, more: Partial<Extract<QueryShape, { state: 'select' }>> = {}): QueryShape =>
    ({ ...only(ORDERS), base: { kind: 'table', table: ORDERS, alias: 'o' }, output, ...more }) as QueryShape

  it('asks the database to compute SELECT expressions on the sample rows, separately from WHERE', async () => {
    vi.mocked(api.sampleTable).mockImplementation(async (name, filter) => ({ ...sample(name), ...(filter?.select ? { values: [[2]] } : {}) }))
    const shape = withOutput(out([['o.ORDER_ID', false], ['o.ORDER_ID * 2', true]]), {
      where: { text: 'o.ORDER_ID > 1', complete: true, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] },
    })
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', { where: 'o.ORDER_ID > 1', alias: 'o', select: ['o.ORDER_ID', 'o.ORDER_ID * 2'] })
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', { where: 'o.ORDER_ID > 1', alias: 'o' })
    expect(result.current.projected).toEqual({ status: 'ready', data: { ...sample('ORDERS'), values: [[2]] } })
  })

  it('does not compute plain columns only, unfinished or blocked lists, or while WHERE is being typed', async () => {
    const shapes = [
      withOutput(out([['o.ORDER_ID', false]])),
      withOutput(out([['o.ORDER_ID *', true]], { complete: false })),
      withOutput(out([['seq.NEXTVAL', true]], { blocked: 'NEXTVAL' })),
      withOutput(out([['ROWNUM', true]], { unsupported: 'ROWNUM 컬럼은 아직 계산해 보여 주지 않습니다' })),
      withOutput(out([['o.ORDER_ID * 2', true]]), {
        where: { text: 'o.ORDER_ID >', complete: false, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] },
      }),
    ]
    for (const shape of shapes) {
      const { result, unmount } = renderHook(() => useSamples(shape, true, 0))
      act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
      await flush()
      expect(result.current.projected.status).toBe('idle')
      unmount()
    }
    for (const c of vi.mocked(api.sampleTable).mock.calls) expect(c[1]?.select).toBeUndefined()
  })

  it('computes SELECT expressions over a finished join', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    const shape = { ...joined, output: out([['o.ORDER_ID', false], ["NVL(c.NAME, '-')", true]], { joinCall: 'c' }) } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledWith({
      left: 'ORDERS',
      right: 'CUSTOMERS',
      on: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
      leftAlias: 'o',
      rightAlias: 'c',
      select: ['o.ORDER_ID', "NVL(c.NAME, '-')"],
    })
  })

  it('DISTINCT asks for groups keyed by the SELECT columns, with no aggregates', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    const order: OrderShape = { text: 'o.CUSTOMER_ID', items: [{ expr: 'o.CUSTOMER_ID', dir: null, nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
    const shape = withOutput(out([['o.CUSTOMER_ID', false]]), { distinct: true, order })
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith({ left: 'ORDERS', leftAlias: 'o', groupBy: ['o.CUSTOMER_ID'], aggregates: [], orderBy: order.items })
    expect(result.current.grouped.status).toBe('ready')
    // ORDER BY는 그룹(중복을 뺀 행)의 순서이므로 대표 행의 순위로는 묻지 않는다.
    for (const c of vi.mocked(api.sampleTable).mock.calls) expect(c[1]?.orderBy).toBeUndefined()
  })

  it('DISTINCT의 ORDER BY가 SELECT에 없는 식이면 중복을 뺀 결과의 순서로는 묻지 않는다(DB마다 뜻이 달라 최종 결과 표로)', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    const order: OrderShape = { text: 'o.AMOUNT DESC', items: [{ expr: 'o.AMOUNT', dir: 'DESC', nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
    const shape = withOutput(out([['o.CUSTOMER_ID', false]]), { distinct: true, order })
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith({ left: 'ORDERS', leftAlias: 'o', groupBy: ['o.CUSTOMER_ID'], aggregates: [] })
    // 대소문자·띄어쓰기만 다른 같은 식이면 보낸다
    vi.mocked(api.sampleGroup).mockClear()
    const same: OrderShape = { ...order, items: [{ expr: 'O.Customer_Id', dir: null, nulls: null }] }
    renderHook(() => useSamples(withOutput(out([['o.CUSTOMER_ID', false]]), { distinct: true, order: same }), true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({ orderBy: same.items }))
  })

  it('asks for the rows around the cut once the limit looks finished', async () => {
    vi.mocked(api.sampleLimit).mockResolvedValue({ total: 7, resultCount: 2, offset: 0, count: 2, rows: [], sorted: null })
    const limit: LimitShape = { count: 2, offset: 1, syntax: 'FETCH', complete: true, issue: null }
    const order: OrderShape = { text: 'o.ORDER_ID', items: [{ expr: 'o.ORDER_ID', dir: 'DESC', nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
    const shape = withOutput(out([['o.ORDER_ID', false]]), { limit, order })
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleLimit).toHaveBeenCalledWith({
      left: 'ORDERS',
      leftAlias: 'o',
      orderBy: order.items,
      select: ['o.ORDER_ID'],
      count: 2,
      offset: 1,
      syntax: 'FETCH',
    })
    expect(result.current.limited.status).toBe('ready')
    // 제한이 있으면 SELECT 결과는 제한 결과에 함께 나오므로 따로 묻지 않는다.
    expect(result.current.projected.status).toBe('idle')
  })

  it('limits a finished join with its kind and waits for an unfinished limit', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    vi.mocked(api.sampleLimit).mockResolvedValue({ total: 1, resultCount: 1, offset: 0, count: 1, rows: [], sorted: null })
    const limit: LimitShape = { count: 3, offset: 0, syntax: 'ROWNUM', complete: true, issue: null }
    const shape = { ...joined, output: out([['o.ORDER_ID', false]], { joinCall: 'c' }), limit } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleLimit).toHaveBeenCalledWith({
      left: 'ORDERS',
      leftAlias: 'o',
      right: 'CUSTOMERS',
      on: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
      joinKind: 'LEFT',
      rightAlias: 'c',
      select: ['o.ORDER_ID'],
      count: 3,
      offset: 0,
      syntax: 'ROWNUM',
    })
    vi.mocked(api.sampleLimit).mockClear()
    const typing = { ...shape, limit: { ...limit, complete: false } } as QueryShape
    const { result } = renderHook(() => useSamples(typing, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleLimit).not.toHaveBeenCalled()
    expect(result.current.limited.status).toBe('idle')
  })

  it('with ROWNUM the sample rows keep their read order, because ROWNUM cuts before ORDER BY', async () => {
    vi.mocked(api.sampleLimit).mockResolvedValue({ total: 1, resultCount: 1, offset: 0, count: 1, rows: [], sorted: null })
    const order: OrderShape = { text: 'o.ORDER_ID', items: [{ expr: 'o.ORDER_ID', dir: null, nulls: null }], complete: true, blocked: null, issue: null, call: 'o', joinCall: null }
    const rownum = withOutput(out([['o.ORDER_ID', false]]), { order, limit: { count: 3, offset: 0, syntax: 'ROWNUM', complete: true, issue: null } })
    renderHook(() => useSamples(rownum, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    for (const c of vi.mocked(api.sampleTable).mock.calls) expect(c[1]?.orderBy).toBeUndefined()
    vi.mocked(api.sampleTable).mockClear()
    const fetch = withOutput(out([['o.ORDER_ID', false]]), { order, limit: { count: 3, offset: 0, syntax: 'FETCH', complete: true, issue: null } })
    renderHook(() => useSamples(fetch, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(vi.mocked(api.sampleTable).mock.calls.some((c) => c[1]?.orderBy)).toBe(true)
  })

  it('CROSS JOIN asks for every pair without a condition', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    const cross = { ...joined, join: { ...(joined as { join: object }).join, how: 'CROSS', kind: 'INNER', on: null, cond: null, cross: true } } as QueryShape
    renderHook(() => useSamples(cross, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledWith({ left: 'ORDERS', leftAlias: 'o', right: 'CUSTOMERS', rightAlias: 'c', cross: true })
  })

  it('three tables: the earlier joins go as prior, and the chain so far is asked for while the last ON is unfinished', async () => {
    vi.mocked(api.sampleJoin).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: { table: 'CUSTOMERS', columns: [] }, matched: [], leftOnly: [], rightOnly: [] })
    const ITEMS = t('ITEMS', 'ORDER_ID', 'ITEM')
    const first = (joined as { join: object }).join
    const last = { kind: 'INNER', how: 'ON', table: { kind: 'table', table: ITEMS, alias: 'i' }, call: 'i', on: null, cond: null, cross: false, using: [], issue: null }
    const typing = { ...joined, prior: [first], join: last } as QueryShape
    const { result, rerender } = renderHook(({ shape }) => useSamples(shape, true, 0), { initialProps: { shape: typing } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledTimes(1)
    expect(api.sampleJoin).toHaveBeenCalledWith({ left: 'ORDERS', leftAlias: 'o', right: 'CUSTOMERS', rightAlias: 'c', on: 'o.CUSTOMER_ID = c.CUSTOMER_ID' })
    expect(result.current.chain.status).toBe('ready')
    vi.mocked(api.sampleJoin).mockClear()
    rerender({ shape: { ...typing, join: { ...last, cond: 'i.ORDER_ID = o.ORDER_ID' } } as QueryShape })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleJoin).toHaveBeenCalledWith({
      left: 'ORDERS',
      leftAlias: 'o',
      prior: [{ table: 'CUSTOMERS', alias: 'c', kind: 'LEFT', on: 'o.CUSTOMER_ID = c.CUSTOMER_ID' }],
      right: 'ITEMS',
      rightAlias: 'i',
      on: 'i.ORDER_ID = o.ORDER_ID',
    })
    expect(result.current.chain.status).toBe('idle')
  })

  it('an inline view is sampled through its subquery', async () => {
    const view = { kind: 'table', table: { name: 'v', columns: [{ name: 'N', type: '' }] }, alias: 'v', subquery: 'SELECT COUNT(*) AS N FROM orders' }
    const shape = { ...only(ORDERS), base: view, baseCall: 'v' } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('v', { alias: 'v', subquery: 'SELECT COUNT(*) AS N FROM orders' })
  })
})

describe('subqueriesToRun / useSubqueries', () => {
  it('runs inline views and uncorrelated WHERE subqueries, not correlated ones', () => {
    const shape = {
      ...only(ORDERS),
      base: { kind: 'derived', sql: 'SELECT 1 AS X FROM dual', alias: 'v', closed: true },
      where: {
        text: 'x',
        complete: true,
        blocked: null,
        unsupported: null,
        baseCall: 'v',
        joinCall: null,
        subqueries: [
          { sql: 'SELECT A FROM t', role: 'IN', correlated: false },
          { sql: 'SELECT 1 FROM t WHERE t.a = v.x', role: 'EXISTS', correlated: true },
        ],
      },
    } as QueryShape
    expect(subqueriesToRun(shape)).toEqual([
      { sql: 'SELECT 1 AS X FROM dual', with: null },
      { sql: 'SELECT A FROM t', with: null },
    ])
    expect(subqueriesToRun({ ...shape, base: { kind: 'derived', sql: 'SELECT 1', alias: null, closed: false } } as QueryShape)).toEqual([
      { sql: 'SELECT A FROM t', with: null },
    ])
    // 앞에 WITH가 있으면 함께 보낸다.
    expect(subqueriesToRun({ ...shape, with: 'WITH t AS (SELECT 1 A FROM dual)' } as QueryShape)[1]).toEqual({ sql: 'SELECT A FROM t', with: 'WITH t AS (SELECT 1 A FROM dual)' })
  })

  it('asks the server once per subquery after typing pauses, and gives columns for inline views', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['X'], rows: [[1]], total: 1 })
    const q = { sql: 'SELECT 1 AS X FROM dual', with: null }
    const { result, rerender } = renderHook(({ sqls }) => useSubqueries(sqls, true, 0), { initialProps: { sqls: [q] } })
    expect(result.current.get('SELECT 1 AS X FROM dual')?.status).toBe('loading')
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledTimes(1)
    expect(derivedColumns(result.current).get('SELECT 1 AS X FROM dual')).toEqual([{ name: 'X', type: '' }])
    rerender({ sqls: [q, q] })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledTimes(1)
  })

  it('keeps the error of a subquery that cannot run on its own', async () => {
    vi.mocked(api.sampleSubquery).mockRejectedValue(new Error('column not found'))
    const { result } = renderHook(() => useSubqueries([{ sql: 'SELECT c.x FROM t', with: null }], true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.get('SELECT c.x FROM t')).toEqual({ status: 'error', error: 'column not found' })
  })
})

describe('useSamples: WITH, 집합 연산, 분석 함수, ROLLUP', () => {
  const W = 'WITH big AS (SELECT * FROM orders WHERE amount > 1)'
  const big = { kind: 'table', table: { name: 'big', columns: [{ name: 'ORDER_ID', type: '' }] }, alias: 'b', subquery: 'SELECT * FROM big', cte: 'big' }

  it('WITH 이름을 고르는 요청에는 WITH 절을 함께 보낸다', async () => {
    const shape = { ...only(ORDERS), with: W, base: big, baseCall: 'b' } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('big', { alias: 'b', subquery: 'SELECT * FROM big', with: W })
  })

  it('subqueries with a WITH clause are sent with it', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['X'], rows: [], total: 0 })
    renderHook(() => useSubqueries([{ sql: 'SELECT * FROM big', with: W }], true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledWith('SELECT * FROM big', W)
  })

  it('최종 결과를 펼치면(resultRows) 그 행 수로 다시 묻고, 접으면 처음 것을 그대로 쓴다', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['X'], rows: [], total: 0 })
    const shape = { state: 'query', keyword: 'PIVOT', with: null, result: { sql: 'PIVOT t ON g USING SUM(a)', complete: true, blocked: null } } as QueryShape
    const { rerender } = renderHook(({ n }) => useSamples(shape, true, 0, undefined, null, n), { initialProps: { n: null as number | null } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenLastCalledWith('PIVOT t ON g USING SUM(a)', null)
    rerender({ n: 50 })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenLastCalledWith('PIVOT t ON g USING SUM(a)', null, 50)
    rerender({ n: null })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledTimes(2)
  })

  it('구간으로 나눠 계산하는 최종 결과도 펼친 행 수로 묻는다', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['X'], rows: [], total: 0 })
    const head = { start: 14, end: 17, alias: false }
    const shape = { ...only(ORDERS), result: { sql: 'SELECT * FROM ORDERS', complete: true, blocked: null, head: { start: 14, end: 20, alias: false } } } as QueryShape
    renderHook(() => useSamples(shape, true, 0, undefined, 2, 50))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledWith('SELECT * FROM ORDERS', null, 50, { index: 2, head: { ...head, end: 20 } })
  })

  it('pending: 지금 SQL에 필요한 값을 다 받기 전까지 true, 다 받으면(오류여도) false', async () => {
    let resolve!: (v: Awaited<ReturnType<typeof api.sampleSubquery>>) => void
    vi.mocked(api.sampleSubquery).mockImplementation(() => new Promise((r) => (resolve = r)))
    const result0 = { sql: 'PIVOT t ON g USING SUM(a)', complete: true, blocked: null }
    const shape = { state: 'query', keyword: 'PIVOT', with: null, result: result0 } as QueryShape
    const { result, rerender } = renderHook(({ s }) => useSamples(s, true, 0), { initialProps: { s: shape } })
    // 묻기 전(입력이 멈추길 기다리는 동안)에도 true
    expect(result.current.pending).toBe(true)
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    expect(result.current.pending).toBe(true)
    await act(async () => resolve({ columns: ['X'], rows: [], total: 0 }))
    expect(result.current.pending).toBe(false)
    // SQL이 바뀌면 곧바로 다시 true(이전 결과를 다 된 것으로 보지 않는다)
    vi.mocked(api.sampleSubquery).mockRejectedValue(new Error('ORA-00942'))
    rerender({ s: { state: 'query', keyword: 'PIVOT', with: null, result: { ...result0, sql: 'PIVOT u ON g USING SUM(a)' } } as QueryShape })
    expect(result.current.pending).toBe(true)
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.result.status).toBe('error')
    expect(result.current.pending).toBe(false)
  })

  it('다 쓰지 않은 것 같은 문장도 입력이 JUDGE_DELAY_MS 멈추면 DB에 판정을 묻는다(틀렸으면 DB 오류, 맞으면 결과)', async () => {
    vi.mocked(api.sampleSubquery).mockRejectedValue(new Error('ORA-00936: missing expression'))
    const sql = 'SELECT name FROM orders WHERE amount > 1 AND'
    const shape = { state: 'query', keyword: 'SELECT', with: null, result: { sql, complete: false, blocked: null } } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    // 빠르게 치는 동안에는 묻지 않는다
    expect(api.sampleSubquery).not.toHaveBeenCalled()
    expect(result.current.pending).toBe(true)
    act(() => vi.advanceTimersByTime(JUDGE_DELAY_MS - SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledWith(sql, null)
    expect(result.current.result).toEqual({ status: 'error', error: 'ORA-00936: missing expression' })
    expect(result.current.pending).toBe(false)
  })

  it('데이터를 바꿀 수 있는 단어가 있으면 실행하지 않고, 입력이 멈추면 DB에 해석만 시킨다', async () => {
    vi.mocked(api.parseSql).mockRejectedValue(new Error('실행하면 DB가 오류를 냅니다: ORA-00936: missing expression'))
    const sql = 'SELECT * FROM orders WHERE order_id = (INSERT INTO t VALUES (1))'
    const shape = { state: 'query', keyword: 'SELECT', with: null, result: { sql, complete: true, blocked: 'INSERT' } } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.parseSql).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(JUDGE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).not.toHaveBeenCalled()
    expect(api.parseSql).toHaveBeenCalledWith(sql)
    expect(result.current.parsed).toEqual({ status: 'error', error: '실행하면 DB가 오류를 냅니다: ORA-00936: missing expression' })
  })

  it('pending: 물을 것이 없거나 꺼져 있으면 false', () => {
    const { result } = renderHook(() => useSamples({ state: 'empty' }, true, 0))
    expect(result.current.pending).toBe(false)
    const shape = { state: 'query', keyword: 'PIVOT', with: null, result: { sql: 'PIVOT t ON g USING SUM(a)', complete: true, blocked: null } } as QueryShape
    const off = renderHook(() => useSamples(shape, false, 0))
    expect(off.result.current.pending).toBe(false)
  })

  it('집합 연산 결과를 펼치면 resultRows를 함께 보낸다', async () => {
    vi.mocked(api.sampleSetOp).mockResolvedValue({ branches: [], columns: [], rows: [], total: 0 })
    const shape: QueryShape = {
      state: 'setop',
      with: null,
      branches: [
        { sql: 'SELECT a FROM x', complete: true },
        { sql: 'SELECT a FROM y', complete: true },
      ],
      ops: ['UNION'],
      whole: 'SELECT a FROM x UNION SELECT a FROM y',
      result: { sql: 'SELECT a FROM x UNION SELECT a FROM y', complete: true, blocked: null },
      complete: true,
      blocked: null,
      note: null,
    }
    renderHook(() => useSamples(shape, true, 0, undefined, null, 50))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSetOp).toHaveBeenCalledWith({ branches: ['SELECT a FROM x', 'SELECT a FROM y'], whole: 'SELECT a FROM x UNION SELECT a FROM y', resultRows: 50 })
  })

  it('집합 연산은 다 쓴 뒤 가지와 전체를 한 번에 묻는다', async () => {
    vi.mocked(api.sampleSetOp).mockResolvedValue({ branches: [], columns: [], rows: [], total: 0 })
    const shape: QueryShape = {
      state: 'setop',
      with: null,
      branches: [
        { sql: 'SELECT a FROM x', complete: true },
        { sql: 'SELECT a FROM', complete: false },
      ],
      ops: ['UNION'],
      whole: 'SELECT a FROM x UNION SELECT a FROM',
      result: { sql: 'SELECT a FROM x UNION SELECT a FROM', complete: true, blocked: null },
      complete: false,
      blocked: null,
      note: null,
    }
    const { result, rerender } = renderHook(({ s }) => useSamples(s, true, 0), { initialProps: { s: shape } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSetOp).not.toHaveBeenCalled()
    const done = { ...shape, branches: [shape.branches[0], { sql: 'SELECT a FROM y', complete: true }], whole: 'SELECT a FROM x UNION SELECT a FROM y', complete: true }
    rerender({ s: done })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSetOp).toHaveBeenCalledWith({ branches: ['SELECT a FROM x', 'SELECT a FROM y'], whole: 'SELECT a FROM x UNION SELECT a FROM y' })
    expect(result.current.setop.status).toBe('ready')
    rerender({ s: { ...done, blocked: 'NEXTVAL' } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSetOp).toHaveBeenCalledTimes(1)
  })

  it('분석 함수는 대표 행이 아니라 전체 결과로 계산하도록 묻는다', async () => {
    vi.mocked(api.sampleWindow).mockResolvedValue({ total: 0, partitions: 0, rows: [] })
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
      scalarSubquery: false,
      window: { label: 'rn', func: 'ROW_NUMBER', partition: ['o.CUSTOMER_ID'], order: [{ expr: 'o.ORDER_ID', dir: null, nulls: null }], frame: false, complete: true },
    }
    const shape = { ...only(ORDERS), output } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleWindow).toHaveBeenCalledWith({
      left: 'ORDERS',
      leftAlias: 'o',
      select: ['o.ORDER_ID', 'ROW_NUMBER() OVER (PARTITION BY o.CUSTOMER_ID ORDER BY o.ORDER_ID)'],
      partitionBy: ['o.CUSTOMER_ID'],
      windowOrder: [{ expr: 'o.ORDER_ID', dir: null, nulls: null }],
    })
    expect(result.current.projected.status).toBe('idle')
  })

  it('ROLLUP은 펼친 묶음을 함께 보낸다', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    const group = {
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
    renderHook(() => useSamples({ ...only(ORDERS), group } as QueryShape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({ groupBy: ['o.CUSTOMER_ID'], groupingSets: [[0], []] }))
  })
})


describe('useSamples: 최종 결과', () => {
  it('다 쓴 SELECT는 문장 전체를 WITH와 함께 실행해 본다', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['A'], rows: [[1]], total: 1 })
    const shape = { ...only(ORDERS), with: 'WITH t AS (SELECT 1 a FROM dual)', result: { sql: 'SELECT a FROM t', complete: true, blocked: null } } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledWith('SELECT a FROM t', 'WITH t AS (SELECT 1 a FROM dual)')
    expect(result.current.result).toEqual({ status: 'ready', data: { columns: ['A'], rows: [[1]], total: 1 } })
  })

  it('쓰는 중이거나 막힌 단어가 있으면 묻지 않는다', async () => {
    for (const r of [{ sql: 'SELECT * FROM', complete: false, blocked: null }, { sql: 'SELECT s.NEXTVAL FROM dual', complete: true, blocked: 'NEXTVAL' }]) {
      renderHook(() => useSamples({ ...only(ORDERS), result: r } as QueryShape, true, 0))
    }
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).not.toHaveBeenCalled()
  })
})

describe('useSamples: 계층 쿼리', () => {
  const H = 'SELECT LEVEL AS "SQLP_LEVEL", o.order_id FROM orders o CONNECT BY PRIOR o.order_id = o.customer_id'
  const hier = (complete: boolean) =>
    ({ ...only(ORDERS), hierarchy: { start: null, connect: 'PRIOR o.order_id = o.customer_id', nocycle: false, complete, blocked: null, sql: H } }) as QueryShape

  it('LEVEL을 붙인 쿼리의 앞쪽 30행과 행 수·깊이·시작 행 수를 묻는다', async () => {
    vi.mocked(api.sampleSubquery).mockImplementation(async (sql) =>
      sql.startsWith('SELECT COUNT') ? { columns: ['N', 'D', 'R'], rows: [[7, 3, 2]], total: 1 } : { columns: ['SQLP_LEVEL', 'ORDER_ID'], rows: [[1, 1]], total: 7 },
    )
    const { result } = renderHook(() => useSamples(hier(true), true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenCalledWith(H, null, 30)
    expect(api.sampleSubquery).toHaveBeenCalledWith(
      `SELECT COUNT(*) AS "N", MAX("SQLP_LEVEL") AS "D", COUNT(CASE WHEN "SQLP_LEVEL" = 1 THEN 1 END) AS "R" FROM (\n${H}\n) "SQLP_H"`,
      null,
    )
    expect(result.current.hierarchy).toEqual({ status: 'ready', data: { columns: ['SQLP_LEVEL', 'ORDER_ID'], rows: [[1, 1]], total: 7 } })
    expect(result.current.hierarchyStats).toMatchObject({ status: 'ready' })
  })

  it('LEVEL·SYS_CONNECT_BY_PATH 같은 SELECT 식은 대표 행으로 따로 계산하지 않는다(CONNECT BY 없이는 DB가 거절)', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['X'], rows: [], total: 0 })
    const output = {
      items: [{ expr: "SYS_CONNECT_BY_PATH(o.order_id, '/')", label: 'P', computed: true }],
      complete: true, blocked: null, unsupported: null, call: 'o', joinCall: null, scalarSubquery: false, window: null,
    }
    const { result } = renderHook(() => useSamples({ ...hier(true), output } as QueryShape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.projected.status).toBe('idle')
    expect(api.sampleTable).not.toHaveBeenCalledWith('ORDERS', expect.objectContaining({ select: expect.anything() }))
  })

  it('쓰는 중이면 묻지 않는다', async () => {
    renderHook(() => useSamples(hier(false), true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).not.toHaveBeenCalled()
  })
})

describe('useSamples: 구조를 바꾸는 문장', () => {
  const ddl = (over: Partial<DdlShape>): QueryShape =>
    ({
      state: 'ddl', kind: 'DROP', name: 'ORDERS', table: { kind: 'table', table: ORDERS, alias: null }, columns: [], asSelect: null, defaultValue: null, notNull: false,
      constraint: null, target: [], unique: false, sequence: null, complete: true, blocked: null, issue: null, ...over,
    }) as QueryShape
  const run = async (shape: QueryShape) => {
    const r = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    return r.result
  }

  it('테이블을 쓰는 문장은 그 테이블의 대표 행을 묻는다', async () => {
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'ORDERS', columns: ['ORDER_ID'], rows: [[1]] })
    const r = await run(ddl({ kind: 'TRUNCATE' }))
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS')
    expect(r.current.base.status).toBe('ready')
  })

  it('AS SELECT는 그 SELECT의 결과를 묻는다', async () => {
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: ['A'], rows: [[1]], total: 1 })
    await run(ddl({ kind: 'CREATE_TABLE', name: 'BIG', table: null, asSelect: 'SELECT * FROM orders' }))
    expect(api.sampleSubquery).toHaveBeenCalledWith('SELECT * FROM orders', null)
  })

  it('컬럼 추가는 기존 행에 들어갈 값, 제약은 어기는 행, UNIQUE 인덱스는 겹치는 행을 묻는다', async () => {
    vi.mocked(api.previewAddColumn).mockResolvedValue({ table: 'ORDERS', columns: ['ORDER_ID'], rows: [[1]], value: 'x', total: 1 })
    vi.mocked(api.previewConstraint).mockResolvedValue({ table: 'ORDERS', columns: ['ORDER_ID'], rows: [], violating: 0, total: 1 })
    const r = await run(ddl({ kind: 'ADD_COLUMN', columns: [{ name: 'MEMO', type: 'VARCHAR2(9)' }], defaultValue: "'x'" }))
    expect(api.previewAddColumn).toHaveBeenCalledWith({ table: 'ORDERS', defaultValue: "'x'" })
    expect(r.current.ddl.status).toBe('ready')
    await run(ddl({ kind: 'CONSTRAINT', constraint: { kind: 'CHECK', columns: [], check: 'AMOUNT > 0', refTable: null, refColumns: [] } }))
    expect(api.previewConstraint).toHaveBeenCalledWith({ table: 'ORDERS', kind: 'CHECK', columns: [], check: 'AMOUNT > 0' })
    await run(ddl({ kind: 'INDEX', name: 'IX', unique: true, target: ['CUSTOMER_ID'] }))
    expect(api.previewConstraint).toHaveBeenCalledWith({ table: 'ORDERS', kind: 'UNIQUE', columns: ['CUSTOMER_ID'] })
  })

  it('쓰는 중·막힌 단어·없는 테이블이면 묻지 않는다', async () => {
    await run(ddl({ kind: 'ADD_COLUMN', complete: false }))
    await run(ddl({ kind: 'CONSTRAINT', constraint: { kind: 'CHECK', columns: [], check: 'x', refTable: null, refColumns: [] }, blocked: 'DELETE' }))
    await run(ddl({ kind: 'DROP', table: { kind: 'unknown', text: 'nope' } }))
    expect(api.previewAddColumn).not.toHaveBeenCalled()
    expect(api.previewConstraint).not.toHaveBeenCalled()
    expect(api.sampleTable).not.toHaveBeenCalled()
  })
})

describe('useSamples: MERGE·INSERT ALL', () => {
  const run = async (shape: QueryShape) => {
    const r = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    return r.result
  }
  const T = { kind: 'table', table: ORDERS, alias: null } as const

  it('MERGE는 바뀌는·지워지는·들어가는 행을 묻는다', async () => {
    vi.mocked(api.previewMerge).mockResolvedValue({ table: 'ORDERS', columns: [], before: [], after: [], deleted: null, changed: [], updatedTotal: 0, deletedTotal: null, inserted: [], omitted: [], insertedTotal: 0, duplicateTargets: 0 })
    const r = await run({
      state: 'merge', target: T, targetAlias: 't', source: 'customers', sourceSubquery: null, sourceAlias: 's', on: 't.a = s.a',
      sets: [{ column: 'b', expr: 's.b' }], updateWhere: null, deleteWhere: null, insertColumns: [], insertValues: ['s.a'], insertWhere: null, complete: true, blocked: null,
    })
    expect(api.previewMerge).toHaveBeenCalledWith({
      target: 'ORDERS', targetAlias: 't', source: 'customers', sourceAlias: 's', on: 't.a = s.a', sets: [{ column: 'b', expr: 's.b' }], insertColumns: [], insertValues: ['s.a'],
    })
    expect(r.current.change.status).toBe('ready')
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS')
  })

  it('INSERT ALL은 INTO마다 들어갈 행을 묻는다', async () => {
    vi.mocked(api.previewInsertMulti).mockResolvedValue({ sourceTotal: 1, branches: [] })
    await run({ state: 'insertMulti', mode: 'FIRST', select: 'SELECT * FROM orders', branches: [{ when: 'a > 1', else: false, table: T, columns: [], values: ['a'] }, { when: null, else: true, table: T, columns: [], values: [] }], complete: true, blocked: null })
    expect(api.previewInsertMulti).toHaveBeenCalledWith({
      mode: 'FIRST', select: 'SELECT * FROM orders', branches: [{ when: 'a > 1', table: 'ORDERS', columns: [], values: ['a'] }, { when: null, table: 'ORDERS', columns: [], values: [] }],
    })
  })
})

describe('useSamples: 그룹 결과의 DISTINCT·행 개수 제한·분석 함수', () => {
  it('그룹 요청에 함께 보낸다', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    const shape = {
      ...only(ORDERS),
      group: {
        keys: ['CUSTOMER_ID'], sets: null, aggregates: ['COUNT(*)'], having: null, complete: true, blocked: null, implicit: false, call: null, joinCall: null,
        distinctOn: ['COUNT(*)'], windows: [{ label: 'R', expr: 'RANK() OVER (ORDER BY COUNT(*))' }],
        limit: { count: 2, offset: 1, syntax: 'FETCH', complete: true, issue: null, ties: true },
      },
    } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({
      groupBy: ['CUSTOMER_ID'], distinctOn: ['COUNT(*)'], windows: ['RANK() OVER (ORDER BY COUNT(*))'], limit: { count: 2, offset: 1, ties: true },
    }))
  })

  it('DISTINCT만 쓴 문장의 행 개수 제한도 중복을 뺀 결과에 적용한다', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    const shape = {
      ...only(ORDERS),
      distinct: true,
      output: { items: [{ expr: 'CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false }], complete: true, blocked: null, call: null, joinCall: null, unsupported: null, scalarSubquery: false, window: null },
      limit: { count: 2, offset: 0, syntax: 'FETCH', complete: true, issue: null },
    } as QueryShape
    renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({ groupBy: ['CUSTOMER_ID'], limit: { count: 2, offset: 0 } }))
    expect(api.sampleLimit).not.toHaveBeenCalled()
  })
})

describe('useSamples: DISTINCT와 분석 함수', () => {
  it('분석 함수는 중복을 빼기 전 행으로 먼저 계산하고, 그 결과로 같은 행을 합친다', async () => {
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    vi.mocked(api.sampleWindow).mockResolvedValue({ total: 0, partitions: 0, rows: [] })
    const win = 'COUNT(*) OVER (PARTITION BY CUSTOMER_ID)'
    const shape = {
      ...only(ORDERS),
      distinct: true,
      output: {
        items: [{ expr: 'CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false }, { expr: win, label: 'CNT', computed: true }],
        complete: true, blocked: null, call: null, joinCall: null, unsupported: null, scalarSubquery: false,
        window: { label: 'CNT', func: 'COUNT', partition: ['CUSTOMER_ID'], order: [], frame: false, complete: true },
      },
      limit: { count: 2, offset: 0, syntax: 'FETCH', complete: true, issue: null },
    } as QueryShape
    const { result } = renderHook(() => useSamples(shape, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleWindow).toHaveBeenCalledWith(expect.objectContaining({ left: 'ORDERS', select: ['CUSTOMER_ID', win], partitionBy: ['CUSTOMER_ID'], windowOrder: [] }))
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({ groupBy: ['CUSTOMER_ID', win], aggregates: [], limit: { count: 2, offset: 0 } }))
    expect(result.current.windowed.status).toBe('ready')
    expect(result.current.grouped.status).toBe('ready')
    expect(api.sampleLimit).not.toHaveBeenCalled()
  })
})

describe('useSamples: 데이터를 나눠 계산하기', () => {
  it('구간 번호가 있으면 첫 테이블을 쓰는 요청에만 붙인다', async () => {
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'ORDERS', columns: [], rows: [] })
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'ORDERS', columns: [] }, right: null, keys: [], aggregates: [], totalGroups: 0, groups: [] })
    const shape = {
      ...only(ORDERS),
      group: { keys: ['CUSTOMER_ID'], sets: null, aggregates: ['COUNT(*)'], having: null, complete: true, blocked: null, implicit: false, call: null, joinCall: null },
    } as QueryShape
    renderHook(() => useSamples(shape, true, 0, undefined, 3))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS', undefined, 3)
    expect(api.sampleGroup).toHaveBeenCalledWith(expect.objectContaining({ groupBy: ['CUSTOMER_ID'] }), 3)
  })

  it('최종 결과도 첫 테이블 자리만 구간으로 바꿔 묻는다(WITH로 만든 이름은 나누지 않는다)', async () => {
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'ORDERS', columns: [], rows: [] })
    vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: [], rows: [], total: 0 })
    const head = { start: 14, end: 20, alias: false }
    const shape = { ...only(ORDERS), result: { sql: 'SELECT * FROM ORDERS', complete: true, blocked: null, head } } as QueryShape
    const { rerender } = renderHook(({ c }) => useSamples(shape, true, 0, undefined, c), { initialProps: { c: 2 as number | null } })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenLastCalledWith('SELECT * FROM ORDERS', null, undefined, { index: 2, head })
    rerender({ c: null })
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenLastCalledWith('SELECT * FROM ORDERS', null)

    vi.mocked(api.sampleSubquery).mockClear()
    const cte = { ...shape, base: { ...(shape as Extract<QueryShape, { state: 'select' }>).base, cte: 'ORDERS' } } as QueryShape
    renderHook(() => useSamples(cte, true, 1, undefined, 2))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleSubquery).toHaveBeenLastCalledWith('SELECT * FROM ORDERS', null)
  })

  it('시간 초과 오류는 timeout으로 표시한다', async () => {
    vi.mocked(api.sampleTable).mockRejectedValue(Object.assign(new Error('정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다'), { timeout: true }))
    const { result } = renderHook(() => useSamples(only(ORDERS), true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(result.current.base).toEqual({ status: 'error', error: '정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다', timeout: true })
  })
})
