import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import type { TableInfo } from '../api'
import type { QueryShape } from './queryShape'
import { useSamples, SAMPLE_DELAY_MS } from './useSamples'

vi.mock('../api')

const t = (name: string, ...cols: string[]): TableInfo => ({ name, columns: cols.map((c) => ({ name: c, type: 'VARCHAR' })) })
const ORDERS = t('ORDERS', 'ORDER_ID', 'CUSTOMER_ID')
const CUSTOMERS = t('CUSTOMERS', 'CUSTOMER_ID', 'NAME')

const only = (table: TableInfo): QueryShape => ({
  state: 'select',
  base: { kind: 'table', table, alias: null },
  join: null,
  where: null,
  note: null,
})
const joined: QueryShape = {
  state: 'select',
  base: { kind: 'table', table: ORDERS, alias: 'o' },
  join: { kind: 'LEFT', table: { kind: 'table', table: CUSTOMERS, alias: 'c' }, on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null },
  where: null,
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
    expect(api.sampleJoin).toHaveBeenCalledWith({ left: 'ORDERS', right: 'CUSTOMERS', leftColumn: 'CUSTOMER_ID', rightColumn: 'CUSTOMER_ID' })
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
      where: { text, complete, blocked: null, baseCall: 'o', joinCall: null },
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
      ({ ...shape, where: { text: "c.NAME = 'a'", complete: true, blocked: null, baseCall: 'o', joinCall: 'c' } }) as QueryShape
    const pending = withWhere({ ...joined, join: { ...(joined as { join: object }).join, on: null } } as QueryShape)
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
      leftColumn: 'CUSTOMER_ID',
      rightColumn: 'CUSTOMER_ID',
      where: "c.NAME = 'a'",
      leftAlias: 'o',
      rightAlias: 'c',
    })
    expect(result.current.filtered.status).toBe('ready')
  })

  it('never sends a condition that could change data', async () => {
    const blocked = { ...only(ORDERS), where: { text: 'seq.NEXTVAL > 0', complete: true, blocked: 'NEXTVAL', baseCall: null, joinCall: null } } as QueryShape
    const { result } = renderHook(() => useSamples(blocked, true, 0))
    act(() => vi.advanceTimersByTime(SAMPLE_DELAY_MS))
    await flush()
    expect(api.sampleTable).toHaveBeenCalledTimes(1)
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS')
    expect(result.current.filtered.status).toBe('idle')
  })
})
