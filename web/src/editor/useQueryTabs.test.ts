import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useQueryTabs } from './useQueryTabs'

describe('useQueryTabs', () => {
  it('처음엔 탭 하나(쿼리 1)', () => {
    const { result: r } = renderHook(() => useQueryTabs('SELECT * FROM dual'))
    expect(r.current.tabs.map((t) => t.title)).toEqual(['쿼리 1'])
    expect(r.current.sql).toBe('SELECT * FROM dual')
    expect(r.current.result).toEqual({ kind: 'idle' })
  })

  it('탭마다 SQL과 결과를 따로 갖는다', () => {
    const { result: r } = renderHook(() => useQueryTabs('A'))
    const first = r.current.activeId
    act(() => r.current.setResultIn(first, { kind: 'note', note: '1번 결과' }))
    act(() => r.current.add())
    expect(r.current.tabs.map((t) => t.title)).toEqual(['쿼리 1', '쿼리 2'])
    expect(r.current.sql).toBe('')
    expect(r.current.result).toEqual({ kind: 'idle' })
    act(() => r.current.setSql('B'))
    act(() => r.current.select(first))
    expect(r.current.sql).toBe('A')
    expect(r.current.result).toEqual({ kind: 'note', note: '1번 결과' })
  })

  it('다른 탭을 보는 중에도 실행한 탭에 결과가 들어간다', () => {
    const { result: r } = renderHook(() => useQueryTabs('A'))
    const first = r.current.activeId
    act(() => r.current.add())
    act(() => r.current.setResultIn(first, { kind: 'running' }))
    expect(r.current.result).toEqual({ kind: 'idle' })
    expect(r.current.running).toBe(true)
  })

  it('닫으면 옆 탭으로, 마지막 탭은 닫지 않고, 닫은 탭은 다시 열 수 있다', () => {
    const { result: r } = renderHook(() => useQueryTabs('A'))
    act(() => r.current.add())
    act(() => r.current.setSql('B'))
    const second = r.current.activeId
    act(() => r.current.close(second))
    expect(r.current.tabs.map((t) => t.title)).toEqual(['쿼리 1'])
    expect(r.current.sql).toBe('A')
    expect(r.current.closed?.title).toBe('쿼리 2')
    act(() => r.current.close(r.current.activeId))
    expect(r.current.tabs).toHaveLength(1)
    act(() => r.current.reopen())
    expect(r.current.tabs.map((t) => t.title)).toEqual(['쿼리 1', '쿼리 2'])
    expect(r.current.sql).toBe('B')
    expect(r.current.closed).toBeNull()
  })

  it('새 탭 번호는 닫힌 탭과 겹치지 않는다', () => {
    const { result: r } = renderHook(() => useQueryTabs('A'))
    act(() => r.current.add())
    act(() => r.current.close(r.current.activeId))
    act(() => r.current.add())
    expect(r.current.tabs.map((t) => t.title)).toEqual(['쿼리 1', '쿼리 3'])
  })

  it('이름을 바꿀 수 있고, 빈 이름은 무시한다', () => {
    const { result: r } = renderHook(() => useQueryTabs('A'))
    act(() => r.current.rename(r.current.activeId, '  매출 집계 '))
    expect(r.current.tabs[0].title).toBe('매출 집계')
    act(() => r.current.rename(r.current.activeId, '   '))
    expect(r.current.tabs[0].title).toBe('매출 집계')
  })

  it('실행 중인 탭은 닫지 않는다', () => {
    const { result: r } = renderHook(() => useQueryTabs('A'))
    act(() => r.current.add())
    const second = r.current.activeId
    act(() => r.current.setResultIn(second, { kind: 'running' }))
    act(() => r.current.close(second))
    expect(r.current.tabs).toHaveLength(2)
  })
})
