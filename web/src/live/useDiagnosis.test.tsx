import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from '../api'
import type { TableInfo } from '../api'
import { readShape } from './queryShape'
import { useEmptyDiagnosis } from './useDiagnosis'
import type { Load } from './useSamples'

vi.mock('../api')

const tables: TableInfo[] = [{ name: 'ORDERS', columns: [{ name: 'STATUS', type: 'VARCHAR2' }] }]
const sql = "SELECT * FROM orders WHERE status = 'Y'"
const shape = readShape(sql, sql.length, tables)
const empty: Load<api.SubquerySample> = { status: 'ready', data: { columns: ['STATUS'], rows: [], total: 0 } }
const some: Load<api.SubquerySample> = { status: 'ready', data: { columns: ['STATUS'], rows: [['Y']], total: 1 } }
const diagnosis: api.Diagnosis = { steps: [{ label: 'ORDERS', rows: 3 }], conditions: [{ text: "status = 'Y'", after: 0, alone: 0 }], hint: null }
const flush = () => act(async () => {})

describe('useEmptyDiagnosis', () => {
  beforeEach(() => vi.mocked(api.diagnoseEmpty).mockResolvedValue(diagnosis))
  afterEach(() => vi.resetAllMocks())

  it('최종 결과가 0행일 때만 묻는다', async () => {
    const { result, rerender } = renderHook(({ load }) => useEmptyDiagnosis(shape, load, true, 0), { initialProps: { load: some } })
    await flush()
    expect(api.diagnoseEmpty).not.toHaveBeenCalled()
    expect(result.current).toBeUndefined()
    rerender({ load: empty })
    await flush()
    expect(api.diagnoseEmpty).toHaveBeenCalledWith({ table: 'ORDERS', alias: 'orders', joins: [], conditions: ["status = 'Y'"] })
    expect(result.current).toEqual({ status: 'ready', data: diagnosis })
  })

  it('같은 문장·같은 데이터면 다시 묻지 않고, 데이터가 바뀌면 다시 묻는다', async () => {
    const { rerender } = renderHook(({ v }) => useEmptyDiagnosis(shape, empty, true, v), { initialProps: { v: 0 } })
    await flush()
    rerender({ v: 0 })
    await flush()
    expect(api.diagnoseEmpty).toHaveBeenCalledTimes(1)
    rerender({ v: 1 })
    await flush()
    expect(api.diagnoseEmpty).toHaveBeenCalledTimes(2)
  })

  it('답이 비어 있으면 오류로 받는다(화면이 깨지지 않게)', async () => {
    vi.mocked(api.diagnoseEmpty).mockReturnValue(undefined as never)
    const { result } = renderHook(() => useEmptyDiagnosis(shape, empty, true, 0))
    await flush()
    expect(result.current?.status).toBe('error')
  })

  it('실패하면 그 오류, 연결 전이거나 나눠 계산하는 중이면 묻지 않는다', async () => {
    vi.mocked(api.diagnoseEmpty).mockRejectedValue(new Error('시간 초과'))
    const { result } = renderHook(() => useEmptyDiagnosis(shape, empty, true, 0))
    await flush()
    expect(result.current).toEqual({ status: 'error', error: '시간 초과' })
    vi.mocked(api.diagnoseEmpty).mockClear()
    renderHook(() => useEmptyDiagnosis(shape, empty, false, 0))
    const chunked: Load<api.SubquerySample> = { status: 'ready', data: { columns: [], rows: [], total: 0, chunk: { index: 0, count: 3, from: 1, to: 1000, total: 3000 } as never } }
    renderHook(() => useEmptyDiagnosis(shape, chunked, true, 0))
    await flush()
    expect(api.diagnoseEmpty).not.toHaveBeenCalled()
  })
})
