import {
  BaseEdge,
  getBezierPath,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { addRelation, removeRelation, type Relation, type TableInfo } from '../api'
import { groupOf, type Groups } from '../graph'
import { layoutTables, NODE_H, NODE_W } from '../layout'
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

type TableNodeData = { label: string; state: 'selected' | 'linked' | 'dim' | 'normal' }

function TableNode({ data }: NodeProps<Node<TableNodeData>>) {
  return (
    <div className={`table-node ${data.state}`} style={{ width: NODE_W, height: NODE_H }}>
      <Handle id="top-in" type="target" position={Position.Top} className="node-handle" />
      <Handle id="top-out" type="source" position={Position.Top} className="node-handle" />
      <span>{data.label}</span>
      <Handle id="bottom-in" type="target" position={Position.Bottom} className="node-handle" />
      <Handle id="bottom-out" type="source" position={Position.Bottom} className="node-handle" />
    </div>
  )
}

const nodeTypes = { table: TableNode }

type EdgeState = 'normal' | 'active' | 'faded'
type FlowEdgeData = { state: EdgeState }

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

/** 기본 선(실선·점선은 종류대로) 위에, 강조할 때만 빛나는 점이 부모에서 자식 쪽으로 흐르는 선을 겹쳐 그린다. */
function FlowEdge(props: EdgeProps<Edge<FlowEdgeData>>) {
  const [path, labelX, labelY] = getBezierPath(props)
  const active = props.data?.state === 'active'
  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        style={props.style}
        label={props.label}
        labelX={labelX}
        labelY={labelY}
        labelShowBg
        labelBgPadding={[4, 2]}
        labelBgBorderRadius={4}
        interactionWidth={16}
      />
      {active && <path d={path} className="rel-flow" fill="none" />}
    </>
  )
}

const edgeTypes = { flow: FlowEdge }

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
  // 다른 테이블을 고르면 고른 관계는 풀린다.
  const chosenRel = relations.find((r) => r.id === chosen) ?? null
  const positions = useMemo(() => layoutTables(names, relations, groups), [names, relations, groups])
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 240, h: 300 })
  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) setSize({ w: Math.round(r.width), h: Math.round(r.height) })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const viewport = useMemo(() => fitInto(positions, size.w, size.h), [positions, size])

  const nodes: Node<TableNodeData>[] = names.map((name) => ({
    id: name,
    type: 'table',
    position: positions[name] ?? { x: 0, y: 0 },
    width: NODE_W,
    height: NODE_H,
    data: {
      label: name,
      state: chosenRel
        ? name === chosenRel.from.table || name === chosenRel.to.table
          ? 'linked'
          : 'dim'
        : !selected
          ? 'normal'
          : name === selected
            ? 'selected'
            : linked.has(name)
              ? 'linked'
              : 'dim',
    },
    draggable: true,
  }))

  const edges: Edge[] = relations
    .filter((r) => r.from.table !== r.to.table && positions[r.from.table] && positions[r.to.table])
    .map((r) => {
      const state = edgeState(r, selected, linked, chosen)
      // 위에 있는 노드의 아래쪽에서 나가 아래 노드의 위쪽으로 들어가게 해 선이 꼬이지 않게 한다.
      const down = positions[r.to.table].y <= positions[r.from.table].y
      return {
        id: r.id,
        source: r.to.table,
        target: r.from.table,
        sourceHandle: down ? 'bottom-out' : 'top-out',
        targetHandle: down ? 'top-in' : 'bottom-in',
        label: r.kind === 'DECLARED' ? undefined : r.kind === 'MANUAL' ? '직접' : `${Math.round((r.matchRate ?? 0) * 100)}%`,
        type: 'flow',
        data: { state },
        className: `rel-edge ${r.kind.toLowerCase()} ${state}${chosen === r.id ? ' chosen' : ''}`,
        style: r.kind === 'INFERRED' ? { strokeDasharray: '4 5' } : undefined,
      }
    })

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
      </div>

      <div className="diagram" role="group" aria-label="관계도 그림" ref={box}>
        <ReactFlow
          key={`${size.w}x${size.h}:${names.join(',')}:${relations.length}`}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultViewport={viewport}
          minZoom={0.2}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          onNodeClick={(_, n) => onSelect(n.id)}
          onEdgeClick={(_, e) => setChosen(e.id)}
        />
      </div>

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

      {relations.length > 0 && <p className="muted relation-hint">관계를 누르면 관계도에서 그 선과 두 테이블을 보여 줍니다</p>}

      <ul className="relation-list" aria-label="관계 목록">
        {relations.length === 0 && !loading && <li className="muted">찾은 관계가 없습니다</li>}
        {relations.map((r) => (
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

/** 모든 노드가 보이도록 확대 비율과 위치를 정한다(최대 1배). */
function fitInto(positions: Record<string, { x: number; y: number }>, w: number, h: number) {
  const pts = Object.values(positions)
  if (pts.length === 0) return { x: 0, y: 0, zoom: 1 }
  const minX = Math.min(...pts.map((p) => p.x))
  const minY = Math.min(...pts.map((p) => p.y))
  const bw = Math.max(...pts.map((p) => p.x)) + NODE_W - minX
  const bh = Math.max(...pts.map((p) => p.y)) + NODE_H - minY
  const pad = 12
  const zoom = Math.min(1, (w - pad * 2) / bw, (h - pad * 2) / bh)
  return { x: (w - bw * zoom) / 2 - minX * zoom, y: (h - bh * zoom) / 2 - minY * zoom, zoom }
}

function split(value: string): [string, string] {
  const i = value.indexOf('.')
  return [value.slice(0, i), value.slice(i + 1)]
}
