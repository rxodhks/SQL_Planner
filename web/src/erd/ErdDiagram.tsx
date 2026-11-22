import { ReactFlow, ViewportPortal, type Node, type NodeProps } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Relation, TableInfo } from '../api'
import { crowFoot, findHops, oneBar, roundedPath, type Point } from './bridges'
import { buildErdTables, ERD_W, type ErdTable } from './erdModel'
import { layoutErd, type ErdLayout } from './erdLayout'
import { viewFor } from './viewport'
import './ErdDiagram.css'

export type NodeState = 'selected' | 'linked' | 'dim' | 'normal'
export type LineState = 'normal' | 'active' | 'faded'

type Props = {
  label: string
  /** 처음 보여 줄 때 가운데로 가져올 테이블 */
  focus?: string | null
  tables: TableInfo[]
  relations: Relation[]
  expanded: Set<string>
  chosen: string | null
  nodeState: (table: string) => NodeState
  lineState: (r: Relation) => LineState
  onSelect: (table: string) => void
  onChoose: (relationId: string) => void
  onToggle: (table: string) => void
}

type ErdNodeData = { table: ErdTable; state: NodeState; onToggle: (table: string) => void }

function ErdNode({ data }: NodeProps<Node<ErdNodeData>>) {
  const t = data.table
  const extra = t.expanded ? t.shown.filter((c) => !c.key && !c.fk).length : t.hidden
  return (
    <div className={`table-node erd-node ${data.state}`} style={{ width: ERD_W, height: t.height }}>
      <div className="erd-head" title={t.name}>
        {t.name}
      </div>
      {t.shown.map((c) => (
        <div key={c.name} className={`erd-row${c.key ? ' key' : ''}${c.fk ? ' fk' : ''}`} title={`${c.name} ${c.type}`}>
          <span className="erd-mark" aria-hidden="true">
            {c.key ? '🔑' : c.fk ? 'FK' : ''}
          </span>
          <span className="erd-col">{c.name}</span>
          {c.key && c.fk && (
            <span className="erd-mark fk-too" aria-hidden="true">
              FK
            </span>
          )}
        </div>
      ))}
      {extra > 0 && (
        <button
          type="button"
          className="erd-more nodrag nopan"
          aria-label={t.expanded ? `${t.name} 관계 컬럼만 보기` : `${t.name} 컬럼 ${extra}개 더 보기`}
          onClick={(e) => {
            e.stopPropagation()
            data.onToggle(t.name)
          }}
        >
          {t.expanded ? '접기 ▴' : `+${extra}개 ▾`}
        </button>
      )}
    </div>
  )
}

const nodeTypes = { erd: ErdNode }

/**
 * ERD 모양 관계도. 상자는 테이블, 줄은 컬럼이고, 선은 부모 컬럼 줄에서 자식 컬럼 줄로 직각으로 이어진다.
 * 피할 수 없는 교차는 나중 선이 작은 반원 다리로 넘어간다.
 */
export default function ErdDiagram({ label, focus = null, tables, relations, expanded, chosen, nodeState, lineState, onSelect, onChoose, onToggle }: Props) {
  const erd = useMemo(() => buildErdTables(tables, relations, expanded), [tables, relations, expanded])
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

  const [layout, setLayout] = useState<ErdLayout | null>(null)
  // 배치가 새로 올 때마다 늘린다. 처음 위치(defaultViewport)는 ReactFlow가 처음 붙을 때만 읽으므로,
  // 상자 높이·선이 바뀌면 배치를 다시 계산하므로, 다시 붙이는 때는 새 배치가 온 때 하나로 둔다
  // (예전 배치로 한 번, 새 배치로 또 한 번 붙이지 않는다).
  const [layoutVersion, setLayoutVersion] = useState(0)
  const [layoutError, setLayoutError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    layoutErd(erd, relations).then(
      (l) => {
        if (!live) return
        setLayout(l)
        setLayoutVersion((v) => v + 1)
        setLayoutError(null)
      },
      (e: unknown) => {
        if (live) setLayoutError(e instanceof Error ? e.message : String(e))
      },
    )
    return () => {
      live = false
    }
  }, [erd, relations])

  // 배치가 바뀐 상자(이전 배치에 없던 테이블)는 그리지 않아 잠깐이라도 엉뚱한 자리에 보이지 않게 한다.
  const placed = layout ? erd.filter((t) => layout.nodes[t.name]) : []
  const nodes: Node<ErdNodeData>[] = placed.map((t) => ({
    id: t.name,
    type: 'erd',
    position: { x: layout!.nodes[t.name].x, y: layout!.nodes[t.name].y },
    width: ERD_W,
    height: t.height,
    data: { table: t, state: nodeState(t.name), onToggle },
    draggable: false,
  }))

  const drawn = layout ? relations.filter((r) => layout.edges[r.id]) : []
  // 강조된 선을 나중에 그려 위에 오게 하고, 다리도 강조된 선이 놓는다.
  const order = [...drawn].sort((a, b) => rank(lineState(a), a.id === chosen) - rank(lineState(b), b.id === chosen))
  const lines: Point[][] = order.map((r) => layout!.edges[r.id])
  const hops = findHops(lines)
  const viewport = layout ? viewFor(layout, size.w, size.h, (focus && layout.nodes[focus]) || null) : { x: 0, y: 0, zoom: 1 }

  return (
    <div className="diagram" role="group" aria-label={label} ref={box}>
      {layoutError && (
        <p role="alert" className="dialog-error">
          관계도를 그리지 못했습니다: {layoutError}
        </p>
      )}
      <ReactFlow
        key={`${size.w}x${size.h}:${layoutVersion}:${focus ?? ''}`}
        nodes={nodes}
        edges={[]}
        nodeTypes={nodeTypes}
        defaultViewport={viewport}
        minZoom={0.15}
        nodesConnectable={false}
        nodesDraggable={false}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_, n) => onSelect(n.id)}
      >
        {layout && (
          <ViewportPortal>
            <svg className="erd-lines" width={Math.ceil(layout.width)} height={Math.ceil(layout.height)} aria-hidden="true">
              {order.map((r, i) => {
                const pts = lines[i]
                const state = lineState(r)
                const d = roundedPath(pts, hops[i])
                return (
                  <g
                    key={r.id}
                    data-relation={r.id}
                    className={`rel-edge erd-edge ${r.kind.toLowerCase()} ${state}${chosen === r.id ? ' chosen' : ''}`}
                    onClick={() => onChoose(r.id)}
                  >
                    <title>{title(r)}</title>
                    <path d={d} className="erd-hit" />
                    <path d={d} className="erd-line" />
                    <path d={crowFoot(pts)} className="erd-foot" />
                    <path d={oneBar(pts)} className="erd-one" />
                    {state === 'active' && <path d={d} className="rel-flow" fill="none" />}
                  </g>
                )
              })}
            </svg>
          </ViewportPortal>
        )}
      </ReactFlow>
    </div>
  )
}

function rank(state: LineState, chosen: boolean) {
  if (chosen) return 3
  return state === 'active' ? 2 : state === 'normal' ? 1 : 0
}

function title(r: Relation) {
  const kind = r.kind === 'DECLARED' ? '외래 키' : r.kind === 'MANUAL' ? '직접' : `추정 ${Math.round((r.matchRate ?? 0) * 100)}%`
  return `${r.from.table}.${r.from.column} → ${r.to.table}.${r.to.column} (${kind})`
}
