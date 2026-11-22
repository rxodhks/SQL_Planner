import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { addRelation, removeRelation, type Relation, type TableInfo } from '../api'
import ErdDiagram, { type NodeState } from '../erd/ErdDiagram'
import { groupOf, scopeOf, type Groups } from '../graph'
import { joinSql } from '../sqlBuilders'
import './RelationPanel.css'

type Props = {
  tables: TableInfo[]
  relations: Relation[]
  groups: Groups
  selected: string | null
  loading?: boolean
  onSelect: (table: string) => void
  onChanged: () => void
  onWriteJoin?: (sql: string) => void
}

type EdgeState = 'normal' | 'active' | 'faded'
/**
 * 관계를 하나 고르면 그 선만 흐르고 나머지는 흐려진다.
 * 그렇지 않으면 고른 테이블의 묶음 안에 있는 관계가 흐른다.
 */
export function edgeState(r: Relation, selected: string | null, linked: Set<string>, chosen: string | null = null): EdgeState {
  if (chosen) return r.id === chosen ? 'active' : 'faded'
  if (!selected) return 'normal'
  return linked.has(r.from.table) && linked.has(r.to.table) ? 'active' : 'faded'
}

/** 관계를 눌렀을 때 보여 줄 설명. */
export function explain(r: Relation): string {
  if (r.kind === 'DECLARED') return 'DB에 외래 키로 정의된 관계입니다. 여기서는 지울 수 없습니다'
  if (r.kind === 'MANUAL') return '직접 추가한 관계입니다'
  const pct = Math.round((r.matchRate ?? 0) * 100)
  return `${r.from.table}.${r.from.column} 값의 ${pct}%가 ${r.to.table}.${r.to.column}에 있어서 이어진 것으로 추정했습니다`
}

export function describe(r: Relation): string {
  if (r.kind === 'DECLARED') return '외래 키'
  if (r.kind === 'MANUAL') return '직접'
  return `추정 ${Math.round((r.matchRate ?? 0) * 100)}%`
}

export default function RelationPanel({
  tables,
  relations,
  groups,
  selected,
  loading,
  onSelect,
  onChanged,
  onWriteJoin,
}: Props) {
  // 고른 관계는 그때 선택돼 있던 테이블과 함께 기억한다. 테이블 선택이 바뀌면 자연히 풀린다.
  const [pick, setPick] = useState<{ id: string; for: string | null } | null>(null)
  const chosen = pick && pick.for === selected ? pick.id : null
  const setChosen = (id: string | null) => setPick(id ? { id, for: selected } : null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const columns = useMemo(() => tables.flatMap((t) => t.columns.map((c) => `${t.name}.${c.name}`)), [tables])
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const names = useMemo(() => tables.map((t) => t.name), [tables])
  const linked = useMemo(() => new Set(groupOf(selected, groups)), [selected, groups])
  const chosenRel = relations.find((r) => r.id === chosen) ?? null
  // 테이블을 고르면 그 묶음만 그린다. 관계를 고르면 그 관계가 속한 묶음을 그린다.
  const focus = chosenRel ? chosenRel.from.table : selected
  const scope = useMemo(() => scopeOf(focus, names, relations, groups), [focus, names, relations, groups])
  // 목록은 고른 테이블의 묶음 안 관계만 보여 준다. 관계를 하나 골라도 목록은 그대로 둔다.
  const listed = useMemo(
    () => (selected && names.includes(selected) ? relations.filter((r) => linked.has(r.from.table) && linked.has(r.to.table)) : relations),
    [selected, names, relations, linked],
  )
  const scopeTables = useMemo(() => {
    const keep = new Set(scope.tables)
    return tables.filter((t) => keep.has(t.name))
  }, [tables, scope])
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggle = useCallback((t: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(t)) next.delete(t)
      else next.add(t)
      return next
    })
  }, [])
  const [large, setLarge] = useState(false)
  useEffect(() => {
    if (!large) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLarge(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [large])

  const nodeState = (name: string): NodeState =>
    chosenRel
      ? name === chosenRel.from.table || name === chosenRel.to.table
        ? 'linked'
        : 'dim'
      : !selected
        ? 'normal'
        : name === selected
          ? 'selected'
          : linked.has(name)
            ? 'linked'
            : 'dim'

  const diagramProps = {
    focus: chosenRel ? chosenRel.to.table : selected,
    tables: scopeTables,
    relations: scope.relations,
    expanded,
    chosen,
    nodeState,
    lineState: (r: Relation) => edgeState(r, selected, linked, chosen),
    onSelect,
    onChoose: (id: string) => setChosen(id),
    onToggle: toggle,
  }

  if (tables.length < 2) {
    return (
      <>
        <div className="relations-head win-head">
          <h2 className="panel-title">관계도</h2>
        </div>
        <p className="placeholder">관계를 찾을 테이블이 2개 이상 필요합니다</p>
      </>
    )
  }

  async function remove(r: Relation) {
    setError(null)
    try {
      await removeRelation(r.id)
      setChosen(null)
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    const [ft, fc] = split(from || columns[0])
    const [tt, tc] = split(to || columns[0])
    try {
      await addRelation({ table: ft, column: fc }, { table: tt, column: tc })
      setAdding(false)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <div className="relations-head win-head">
        <h2 className="panel-title">관계도</h2>
        {loading && <span className="muted relations-loading">관계를 찾는 중…</span>}
        <button className="btn small relations-large" aria-label="관계도 크게 보기" title="크게 보기" onClick={() => setLarge(true)}>
          ⤢
        </button>
      </div>

      <ErdDiagram label="관계도 그림" {...diagramProps} />
      <p className="muted erd-tip">끌어서 옮기고 휠로 확대합니다 · ⤢ 크게 보기</p>

      {large && (
        <div className="erd-overlay" onClick={() => setLarge(false)}>
          <div className="erd-large" role="dialog" aria-modal="true" aria-label="관계도 크게 보기" onClick={(e) => e.stopPropagation()}>
            <div className="erd-large-head">
              <h2>관계도</h2>
              <span className="muted">
                {focus ? `${focus}이(가) 속한 묶음` : '전체'} · 테이블 {scopeTables.length}개
              </span>
              <button className="btn small" onClick={() => setLarge(false)} autoFocus>
                닫기
              </button>
            </div>
            <ErdDiagram label="큰 관계도 그림" {...diagramProps} />
          </div>
        </div>
      )}

      <div className="legend">
        <span>
          <svg aria-hidden="true" width="24" height="6">
            <path d="M1 3h22" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          외래 키 · 직접
        </span>
        <span>
          <svg aria-hidden="true" width="24" height="6">
            <path d="M1 3h22" stroke="var(--accent)" strokeWidth="1.4" strokeDasharray="3 5" strokeLinecap="round" />
          </svg>
          추정 · 일치율
        </span>
      </div>

      {listed.length > 0 && listed.length !== relations.length && (
        <p className="muted relation-scope">
          {selected}이(가) 속한 묶음의 관계 {listed.length}개 · 전체 {relations.length}개
        </p>
      )}
      {listed.length > 0 && <p className="muted relation-hint">관계를 누르면 관계도에서 그 선과 두 테이블을 보여 줍니다</p>}

      <ul className="relation-list" aria-label="관계 목록">
        {relations.length === 0 && !loading && <li className="muted">찾은 관계가 없습니다</li>}
        {relations.length > 0 && listed.length === 0 && <li className="muted">{selected}은(는) 다른 테이블과 이어진 관계가 없습니다</li>}
        {listed.map((r) => (
          <li key={r.id}>
            <button
              className={chosen === r.id ? 'relation chosen' : 'relation'}
              aria-pressed={chosen === r.id}
              onClick={() => setChosen(chosen === r.id ? null : r.id)}
            >
              <span className="relation-path">
                {r.from.table}.{r.from.column} → {r.to.table}.{r.to.column}
              </span>
              <span className="muted">{describe(r)}</span>
            </button>
            {chosen === r.id && (
              <div className="relation-detail">
                <p>{explain(r)}</p>
                <div className="relation-actions">
                  {onWriteJoin && (
                    <button className="btn small" onClick={() => onWriteJoin(joinSql(r))}>
                      이 관계로 JOIN 쓰기
                    </button>
                  )}
                  {r.kind !== 'DECLARED' && (
                    <button className="btn small danger" onClick={() => remove(r)}>
                      이 관계 지우기
                    </button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>

      {adding ? (
        <form className="relation-form" onSubmit={submit}>
          <label className="field">
            <span>참조하는 컬럼</span>
            <select aria-label="참조하는 컬럼" value={from || columns[0]} onChange={(e) => setFrom(e.target.value)}>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>참조되는 컬럼</span>
            <select aria-label="참조되는 컬럼" value={to || columns[0]} onChange={(e) => setTo(e.target.value)}>
              {columns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <div className="dialog-actions">
            <button type="button" className="btn small" onClick={() => setAdding(false)}>
              취소
            </button>
            <button type="submit" className="btn btn-primary small">
              추가
            </button>
          </div>
        </form>
      ) : (
        <button className="btn small add-relation" onClick={() => setAdding(true)}>
          관계 추가
        </button>
      )}

      {error && (
        <p role="alert" className="dialog-error">
          {error}
        </p>
      )}
    </>
  )
}

function split(value: string): [string, string] {
  const i = value.indexOf('.')
  return [value.slice(0, i), value.slice(i + 1)]
}
