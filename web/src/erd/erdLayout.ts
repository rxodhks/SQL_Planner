import type { ELK as ElkEngine, ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api'
import type { Relation } from '../api'
import type { Point } from './bridges'
import { ERD_W, rowCenter, type ErdTable } from './erdModel'

export type ErdBox = { x: number; y: number; w: number; h: number }
export type ErdLayout = { nodes: Record<string, ErdBox>; edges: Record<string, Point[]>; width: number; height: number }

// ELK는 1.5MB라 관계도를 처음 그릴 때 따로 불러온다.
let engine: Promise<ElkEngine> | null = null
function loadElk(): Promise<ElkEngine> {
  engine ??= import('elkjs/lib/elk.bundled.js').then((m) => new m.default())
  return engine
}

const outPort = (t: string, c: string) => `${t}\u0000${c}\u0000out`
const inPort = (t: string, c: string) => `${t}\u0000${c}\u0000in`

/**
 * ELK 계층 배치로 교차를 줄이고, 선은 직각으로 꺾어 서로 다른 길로 보낸다.
 * 선은 부모(참조되는) 컬럼 줄의 오른쪽에서 나가 자식(참조하는) 컬럼 줄의 왼쪽으로 들어간다.
 */
export async function layoutErd(tables: ErdTable[], relations: Relation[]): Promise<ErdLayout> {
  const byName = new Map(tables.map((t) => [t.name, t]))
  const usable = relations.filter((r) => {
    const from = byName.get(r.from.table)
    const to = byName.get(r.to.table)
    return from && to && r.from.table !== r.to.table && rowCenter(from, r.from.column) !== null && rowCenter(to, r.to.column) !== null
  })
  const ports = new Map<string, { id: string; x: number; y: number; side: 'EAST' | 'WEST'; table: string }>()
  for (const r of usable) {
    const to = byName.get(r.to.table)!
    const from = byName.get(r.from.table)!
    const o = outPort(r.to.table, r.to.column)
    const i = inPort(r.from.table, r.from.column)
    ports.set(o, { id: o, x: ERD_W, y: rowCenter(to, r.to.column)!, side: 'EAST', table: r.to.table })
    ports.set(i, { id: i, x: 0, y: rowCenter(from, r.from.column)!, side: 'WEST', table: r.from.table })
  }
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.considerModelOrder.strategy': 'NONE',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.spacing.nodeNodeBetweenLayers': '56',
      'elk.layered.spacing.edgeNodeBetweenLayers': '16',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '10',
      'elk.spacing.nodeNode': '24',
      'elk.spacing.edgeEdge': '10',
      'elk.spacing.edgeNode': '14',
      'elk.spacing.componentComponent': '32',
      'elk.separateConnectedComponents': 'true',
      'elk.aspectRatio': '0.8',
      'elk.padding': '[top=8,left=8,bottom=8,right=8]',
    },
    children: tables.map((t) => ({
      id: t.name,
      width: ERD_W,
      height: t.height,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      ports: [...ports.values()]
        .filter((p) => p.table === t.name)
        .map((p) => ({ id: p.id, x: p.x, y: p.y, width: 0, height: 0, layoutOptions: { 'elk.port.side': p.side } })),
    })),
    edges: usable.map(
      (r): ElkExtendedEdge => ({
        id: r.id,
        sources: [outPort(r.to.table, r.to.column)],
        targets: [inPort(r.from.table, r.from.column)],
      }),
    ),
  }
  const elk = await loadElk()
  const out = await elk.layout(graph)
  const nodes: Record<string, ErdBox> = {}
  for (const c of out.children ?? []) nodes[c.id] = { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? ERD_W, h: c.height ?? 0 }
  const edges: Record<string, Point[]> = {}
  for (const e of (out.edges ?? []) as ElkExtendedEdge[]) {
    const s = e.sections?.[0]
    if (!s) continue
    edges[e.id] = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => ({ x: p.x, y: p.y }))
  }
  return { nodes, edges, width: out.width ?? 0, height: out.height ?? 0 }
}
