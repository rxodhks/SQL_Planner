import { useCallback, useState } from 'react'
import type { ResultState } from '../components/ResultGrid'

export type QueryTab = { id: number; title: string; sql: string; result: ResultState }

const busy = (r: ResultState) => r.kind === 'running' || (r.kind === 'script' && r.running)

type State = { tabs: QueryTab[]; active: number; next: number; closed: { tab: QueryTab; at: number } | null }

/**
 * 쿼리 탭. 탭마다 SQL과 결과를 따로 갖는다. 실행 결과는 실행을 시작한 탭에 들어간다(다른 탭을 보는 중이어도).
 * 마지막 탭은 닫지 않는다. 바로 전에 닫은 탭 하나는 다시 열 수 있다.
 */
export function useQueryTabs(initialSql: string) {
  const [s, set] = useState<State>({ tabs: [{ id: 1, title: '쿼리 1', sql: initialSql, result: { kind: 'idle' } }], active: 1, next: 2, closed: null })
  const tab = s.tabs.find((t) => t.id === s.active) ?? s.tabs[0]

  const setSql = useCallback((sql: string) => set((p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === p.active ? { ...t, sql } : t)) })), [])
  const setResultIn = useCallback(
    (id: number, result: ResultState) => set((p) => ({ ...p, tabs: p.tabs.map((t) => (t.id === id ? { ...t, result } : t)) })),
    [],
  )
  const add = useCallback(
    () =>
      set((p) => ({
        ...p,
        tabs: [...p.tabs, { id: p.next, title: `쿼리 ${p.next}`, sql: '', result: { kind: 'idle' } }],
        active: p.next,
        next: p.next + 1,
      })),
    [],
  )
  const select = useCallback((id: number) => set((p) => (p.tabs.some((t) => t.id === id) ? { ...p, active: id } : p)), [])
  const close = useCallback(
    (id: number) =>
      set((p) => {
        const at = p.tabs.findIndex((t) => t.id === id)
        if (at < 0 || p.tabs.length === 1 || busy(p.tabs[at].result)) return p
        const tabs = p.tabs.filter((t) => t.id !== id)
        const active = p.active === id ? tabs[Math.min(at, tabs.length - 1)].id : p.active
        return { ...p, tabs, active, closed: { tab: p.tabs[at], at } }
      }),
    [],
  )
  const reopen = useCallback(
    () =>
      set((p) => {
        if (!p.closed) return p
        const tabs = [...p.tabs]
        tabs.splice(Math.min(p.closed.at, tabs.length), 0, p.closed.tab)
        return { ...p, tabs, active: p.closed.tab.id, closed: null }
      }),
    [],
  )
  const rename = useCallback(
    (id: number, title: string) =>
      set((p) => (title.trim() ? { ...p, tabs: p.tabs.map((t) => (t.id === id ? { ...t, title: title.trim() } : t)) } : p)),
    [],
  )

  return {
    tabs: s.tabs,
    activeId: tab.id,
    sql: tab.sql,
    result: tab.result,
    /** 어느 탭에서든 실행 중이면 참(연결은 하나라 한 번에 하나만 실행한다) */
    running: s.tabs.some((t) => busy(t.result)),
    closed: s.closed?.tab ?? null,
    setSql,
    setResultIn,
    add,
    select,
    close,
    reopen,
    rename,
  }
}
