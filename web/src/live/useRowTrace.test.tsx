import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import type { TableInfo } from '../api'
import { readShape } from './queryShape'
import { useRowTrace } from './useRowTrace'
import type { Load } from './useSamples'

vi.mock('../api')

const tables: TableInfo[] = [{ name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }, { name: 'AMOUNT', type: 'NUMBER' }] }]
const sql = 'SELECT order_id, amount FROM orders'
const shape = readShape(sql, sql.length, tables)
const result: Load<api.SubquerySample> = { status: 'ready', data: { columns: ['ORDER_ID', 'AMOUNT'], rows: [[1, 10], [2, 20]], total: 2 } }
const trace: api.Trace = { keys: 2, parts: [{ name: 'ORDERS', call: 'ORDERS', columns: ['ORDER_ID', 'AMOUNT'] }], rows: [[1, 10, 1, 10], [2, 20, 2, 20]], truncated: false }
const flush = () => act(async () => {})

describe('useRowTrace', () => {
  beforeEach(() => vi.mocked(api.traceRow).mockResolvedValue(trace))
  afterEach(() => vi.resetAllMocks())

  it('행을 누르기 전에는 DB에 묻지 않는다', async () => {
    const { result: r } = renderHook(() => useRowTrace(shape, result, true, 0))
    await flush()
    expect(api.traceRow).not.toHaveBeenCalled()
    expect(r.current).toMatchObject({ available: true, selected: null, load: null })
  })

  it('행을 누르면 한 번 묻고, 다른 행을 눌러도 받은 줄에서 다시 고른다', async () => {
    const { result: r } = renderHook(() => useRowTrace(shape, result, true, 0))
    act(() => r.current.select(1))
    await flush()
    expect(api.traceRow).toHaveBeenCalledTimes(1)
    expect(r.current.load).toMatchObject({ status: 'ready', data: { matches: 1, parts: [{ rows: [[2, 20]] }] } })
    act(() => r.current.select(0))
    await flush()
    expect(api.traceRow).toHaveBeenCalledTimes(1)
    expect(r.current.load).toMatchObject({ status: 'ready', data: { parts: [{ rows: [[1, 10]] }] } })
    act(() => r.current.select(null))
    expect(r.current.selected).toBeNull()
  })

  it('데이터가 바뀌면 눌러 둔 행을 놓는다', async () => {
    const { result: r, rerender } = renderHook(({ v }) => useRowTrace(shape, result, true, v), { initialProps: { v: 0 } })
    act(() => r.current.select(0))
    await flush()
    rerender({ v: 1 })
    expect(r.current.selected).toBeNull()
  })

  it('서버 오류는 오류 상태로 받는다', async () => {
    vi.mocked(api.traceRow).mockRejectedValue(new Error('ORA-00904'))
    const { result: r } = renderHook(() => useRowTrace(shape, result, true, 0))
    act(() => r.current.select(0))
    await flush()
    expect(r.current.load).toEqual({ status: 'error', error: 'ORA-00904' })
  })

  it('데이터를 나눠 계산 중이면 추적하지 않는다', async () => {
    const chunked: Load<api.SubquerySample> = { status: 'ready', data: { ...result.data, chunk: { index: 0, count: 3 } } as never }
    const { result: r } = renderHook(() => useRowTrace(shape, chunked, true, 0))
    expect(r.current.available).toBe(false)
  })
})
