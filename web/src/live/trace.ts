import type { CellValue, Trace, TraceRequest } from '../api'
import { joinReady, type QueryShape } from './queryShape'
import { fromItem } from './useSamples'

/** 행 추적 요청과, 요청의 결과 컬럼이 최종 결과의 몇 번째 컬럼인지(at). */
export type TraceTarget = { request: TraceRequest; at: number[]; grouped: boolean }

/** 식을 비교할 때 공백·대소문자는 무시한다(GROUP BY 기준과 SELECT 항목을 맞춰 볼 때) */
const norm = (expr: string) => expr.replace(/\s+/g, '').toUpperCase()

/**
 * 최종 결과의 한 행을 눌렀을 때 DB에 물을 요청.
 * - SELECT가 아니거나 아직 쓰는 중이면 null(추적 자리를 보이지 않는다).
 * - 추적할 수 없는 모양이면 { reason }(왜 못 하는지 보여 준다).
 * 일반 SELECT는 SELECT 항목 전부로 결과 행을 알아보고, GROUP BY는 기준 컬럼으로 그룹을 알아본다.
 */
export function traceTarget(shape: QueryShape, resultColumns: string[]): TraceTarget | { reason: string } | null {
  if (shape.state === 'setop') return { reason: 'UNION·MINUS 같은 집합 연산자는 가지마다 따로 봐야 해서 행 추적을 하지 않습니다' }
  if (shape.state !== 'select') return null
  if (!shape.result || !shape.result.complete || shape.result.blocked) return null
  if (shape.base.kind !== 'table') return { reason: 'FROM이 테이블이 아니면 행 추적을 하지 않습니다' }
  if (shape.hierarchy) return { reason: '계층 쿼리(CONNECT BY)는 행 추적을 하지 않습니다' }
  if (shape.pivot) return { reason: 'PIVOT·UNPIVOT은 행 추적을 하지 않습니다' }
  const joins = [...shape.prior, ...(shape.join ? [shape.join] : [])]
  if (!joins.every(joinReady)) return null
  if (joins.some((j) => j.how === 'PLUS')) return { reason: '오라클 (+) 조인은 행 추적을 하지 않습니다. JOIN … ON으로 쓰면 됩니다' }
  const where = shape.where
  if (where && (!where.complete || where.blocked)) return null
  const output = shape.output
  // *로 끝나는 목록은 쓰다 만 곱셈일 수도 있어 complete가 아니다. 식 없이 컬럼·*만 썼으면 그대로 쓴다.
  if (!output || output.blocked || output.expanded === false || !(output.complete || output.items.every((it) => !it.computed))) return null
  if (output.items.length !== resultColumns.length) {
    return { reason: '결과 컬럼과 SELECT 항목을 하나씩 맞춰 볼 수 없어 행 추적을 하지 않습니다' }
  }

  let columns: string[]
  let at: number[]
  let order: string | null = null
  const group = shape.group
  if (group) {
    if (!group.complete || group.blocked) return null
    if (group.sets) return { reason: 'ROLLUP·CUBE·GROUPING SETS의 소계·총계 행은 행 추적을 하지 않습니다' }
    if (group.distinctOn) return { reason: 'GROUP BY와 DISTINCT를 함께 쓰면 행 추적을 하지 않습니다' }
    at = []
    columns = []
    for (const key of group.keys) {
      const i = output.items.findIndex((it) => norm(it.expr) === norm(key))
      if (i < 0) return { reason: 'GROUP BY 기준이 SELECT에 없어 결과 행이 어느 그룹인지 알 수 없습니다' }
      at.push(i)
      columns.push(output.items[i].expr)
    }
  } else {
    columns = output.items.map((it) => it.expr)
    at = output.items.map((_, i) => i)
    const o = shape.order
    if (o) {
      if (!o.complete || o.blocked || o.issue || o.unresolved) return null
      order = o.text
    }
  }
  return {
    request: {
      ...(shape.with ? { with: shape.with } : {}),
      table: shape.base.table.name,
      ...(shape.base.subquery ? { subquery: shape.base.subquery } : {}),
      alias: shape.baseCall,
      joins: joins.map(fromItem),
      where: where ? where.text : null,
      columns,
      order,
    },
    at,
    grouped: !!group,
  }
}

/** 눌린 행의 값과 DB가 돌려준 값이 같은지. NULL은 NULL끼리, 나머지는 쓴 모양이 달라도 값이 같으면 같다 */
function same(a: CellValue, b: CellValue): boolean {
  if (a === null || b === null) return a === b
  if (a === b) return true
  const x = Number(a)
  const y = Number(b)
  return String(a).trim() !== '' && String(b).trim() !== '' && Number.isFinite(x) && Number.isFinite(y) ? x === y : String(a) === String(b)
}

/** 테이블마다 보여 주는 출처 행의 최대 개수 */
export const TRACE_ROWS = 10

export type TraceSource = {
  name: string
  call: string
  columns: string[]
  /** 서로 다른 출처 행(최대 TRACE_ROWS개) */
  rows: CellValue[][]
  /** 못 보여 주고 남은 서로 다른 출처 행의 수 */
  more: number
  /** 짝이 없어 NULL로 채워진 줄의 수(바깥 조인) */
  padded: number
}

export type TraceView = { matches: number; parts: TraceSource[]; truncated: boolean }

/** DB가 돌려준 줄에서 눌린 행에 해당하는 줄만 골라, 테이블마다 서로 다른 출처 행으로 모은다. */
export function traceView(trace: Trace, at: number[], row: CellValue[]): TraceView {
  const matched = trace.rows.filter((line) => at.every((resultIndex, k) => same(line[k], row[resultIndex])))
  let offset = trace.keys
  const parts = trace.parts.map((p): TraceSource => {
    const from = offset
    offset += p.columns.length
    const seen = new Set<string>()
    const rows: CellValue[][] = []
    let padded = 0
    for (const line of matched) {
      const cells = line.slice(from, offset)
      if (cells.every((c) => c === null)) {
        padded++
        continue
      }
      const key = JSON.stringify(cells)
      if (!seen.has(key)) {
        seen.add(key)
        rows.push(cells)
      }
    }
    return { name: p.name, call: p.call, columns: p.columns, rows: rows.slice(0, TRACE_ROWS), more: Math.max(0, rows.length - TRACE_ROWS), padded }
  })
  return { matches: matched.length, parts, truncated: trace.truncated }
}
