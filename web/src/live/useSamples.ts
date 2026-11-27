import { useEffect, useMemo, useRef, useState } from 'react'
import {
  previewAddColumn,
  previewConstraint,
  previewInsertMulti,
  previewMerge,
  parseSql,
  previewDml,
  sampleGroup,
  sampleJoin,
  sampleLimit,
  sampleSetOp,
  sampleSubquery,
  sampleTable,
  sampleWindow,
  type AddColumnPreview,
  type ResultHead,
  type InsertMultiPreview,
  type InsertMultiRequest,
  type MergePreview,
  type MergeRequest,
  type ConstraintPreview,
  type ConstraintRequest,
  type DmlPreview,
  type FromItem,
  type DmlPreviewRequest,
  type GroupSample,
  type GroupSampleRequest,
  type JoinSample,
  type JoinSampleRequest,
  type LimitSample,
  type LimitSampleRequest,
  type SampleFilter,
  type SetOpRequest,
  type SetOpSample,
  type SubquerySample,
  type TableSample,
  type WindowSample,
  type WindowSampleRequest,
} from '../api'
import type { InsertMultiShape, MergeShape } from './change'
import type { DdlShape } from './ddl'
import { joinReady, subqueryKey, type GroupShape, type JoinShape, type QueryShape, type ResultShape, type Slot } from './queryShape'

/** 입력이 이만큼 멈추면 값을 물어본다. 테이블이 나타나는 것은 기다리지 않는다. */
export const SAMPLE_DELAY_MS = 150
/** 다 쓰지 않은 것 같은 문장은 입력이 이만큼 멈추면 DB에 판정을 묻는다(빠르게 치는 동안 오류가 깜박이지 않게) */
export const JUDGE_DELAY_MS = 1200

export type Load<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: string; timeout?: boolean }

/**
 * filtered: WHERE·ORDER BY를 DB가 판정한 대표 행. JOIN이 완성됐으면 JoinSample, 아니면 TableSample.
 * grouped: GROUP BY(또는 집계만)일 때 그룹 결과와 그룹마다 대표 행.
 */
export type Samples = {
  base: Load<TableSample>
  right: Load<TableSample>
  join: Load<JoinSample>
  filtered: Load<TableSample | JoinSample>
  grouped: Load<GroupSample>
  /** INSERT·UPDATE·DELETE로 바뀔 행(실행하지 않고 조회로 물은 것) */
  preview: Load<DmlPreview>
  /** 계산 컬럼이 있을 때: 대표 행마다 DB가 계산한 SELECT 값(values). WHERE 판정과 따로 묻는다. */
  projected: Load<TableSample | JoinSample>
  /** 행 개수 제한이 있을 때: 실제 결과 순서에서 잘리는 곳 근처의 행 */
  limited: Load<LimitSample>
  /** 셋 이상 이을 때 마지막 조인의 조건을 쓰는 중이면: 그 앞까지 이은 결과(왼쪽에 놓을 것) */
  chain: Load<JoinSample>
  /** 서브쿼리를 따로 실행한 결과(인라인 뷰, WHERE의 IN·EXISTS 등). subqueryKey(WITH 절, 서브쿼리)로 찾는다. */
  subqueries: ReadonlyMap<string, Load<SubquerySample>>
  /** 집합 연산: 가지마다 앞쪽 행과 최종 결과 */
  setop: Load<SetOpSample>
  /** 분석 함수: 전체 데이터에서 계산한 값을 파티션·창 순서로 세운 행 */
  windowed: Load<WindowSample>
  /** 문장 전체를 DB가 그대로 실행한 최종 결과(앞쪽 행과 전체 행 수). 틀린 쿼리면 DB 오류. */
  result: Load<SubquerySample>
  /** 계층 쿼리: LEVEL을 붙여 DB가 실행한 앞쪽 행 */
  hierarchy: Load<SubquerySample>
  /** 계층 쿼리: 전체 행 수(N), 가장 깊은 단계(D), 시작 행 수(R) */
  hierarchyStats: Load<SubquerySample>
  /** 구조를 바꾸는 문장: 새 컬럼 값 또는 제약을 어기는 행 */
  ddl: Load<AddColumnPreview | ConstraintPreview>
  /** MERGE·INSERT ALL/FIRST로 바뀔 행 */
  change: Load<MergePreview | InsertMultiPreview>
  /** 지금 SQL에 필요한 값을 아직 다 받지 못했으면 true(입력이 멈추길 기다리는 동안 포함). 오류도 받은 것으로 친다. */
  pending?: boolean
  /** 데이터를 바꿀 수 있는 단어가 있어 실행하지 않는 문장: DB가 해석만 해 본 결과(거절하면 오류) */
  parsed?: Load<{ ok: boolean }>
}

type Request = (
  | { key: string; kind: 'table'; table: string; filter?: SampleFilter }
  | { key: string; kind: 'join'; join: JoinSampleRequest }
  | { key: string; kind: 'group'; group: GroupSampleRequest }
  | { key: string; kind: 'dml'; dml: DmlPreviewRequest }
  | { key: string; kind: 'limit'; limit: LimitSampleRequest }
  | { key: string; kind: 'setop'; setop: SetOpRequest }
  | { key: string; kind: 'window'; window: WindowSampleRequest }
  | { key: string; kind: 'result'; sql: string; with: string | null; rows?: number; head?: ResultHead }
  | { key: string; kind: 'addColumn'; addColumn: { table: string; defaultValue?: string } }
  | { key: string; kind: 'constraint'; constraint: ConstraintRequest }
  | { key: string; kind: 'merge'; merge: MergeRequest }
  | { key: string; kind: 'insertMulti'; insertMulti: InsertMultiRequest }
  | { key: string; kind: 'parse'; sql: string }
) & { chunk?: number; /** 다 쓰지 않은 것 같은 문장의 판정: 입력이 더 오래 멈춘 뒤(JUDGE_DELAY_MS) 묻는다 */ slow?: boolean }

/** 지금 화면에 필요한 요청들. 키에 version을 넣어 데이터가 바뀌면 새로 묻는다. */
type Wanted = {
  base?: Request
  right?: Request
  join?: Request
  filtered?: Request
  grouped?: Request
  preview?: Request
  projected?: Request
  limited?: Request
  chain?: Request
  setop?: Request
  windowed?: Request
  result?: Request
  hierarchy?: Request
  hierarchyStats?: Request
  parsed?: Request
  ddl?: Request
  change?: Request
}

type TableSlot = Extract<Slot, { kind: 'table' }>
type Select = Extract<QueryShape, { state: 'select' }>

/** 테이블 대표 행 요청. 인라인 뷰면 서브쿼리를 함께 보낸다. */
/** MERGE: 대상 테이블의 대표 행과, 바뀌는·지워지는·새로 들어가는 행 */
function mergeWanted(version: number, m: MergeShape): Wanted {
  if (m.target.kind !== 'table') return {}
  const out: Wanted = { base: tableRequest(version, m.target, null, null) }
  if (!m.complete || m.blocked || !m.on) return out
  const opt = (k: string, v: string | null) => (v ? { [k]: v } : {})
  const merge: MergeRequest = {
    target: m.target.table.name,
    ...opt('targetAlias', m.targetAlias),
    ...opt('source', m.source),
    ...opt('sourceSubquery', m.sourceSubquery),
    ...opt('sourceAlias', m.sourceAlias),
    on: m.on,
    sets: m.sets,
    ...opt('updateWhere', m.updateWhere),
    ...opt('deleteWhere', m.deleteWhere),
    insertColumns: m.insertColumns,
    insertValues: m.insertValues,
    ...opt('insertWhere', m.insertWhere),
    ...opt('sql', m.sql ?? null),
  }
  out.change = { key: `${version}␟merge␟${JSON.stringify(merge)}`, kind: 'merge', merge }
  return out
}

/** INSERT ALL·FIRST: INTO마다 들어갈 행 */
function insertMultiWanted(version: number, m: InsertMultiShape): Wanted {
  if (!m.complete || m.blocked) return {}
  const insertMulti: InsertMultiRequest = {
    mode: m.mode,
    select: m.select,
    branches: m.branches.map((b) => ({ when: b.when, table: b.table.kind === 'table' ? b.table.table.name : '', columns: b.columns, values: b.values })),
    ...(m.sql ? { sql: m.sql } : {}),
  }
  return { change: { key: `${version}␟insertMulti␟${JSON.stringify(insertMulti)}`, kind: 'insertMulti', insertMulti } }
}

/** 구조를 바꾸는 문장: 바뀔 테이블의 대표 행, AS SELECT의 결과, 새 컬럼 값이나 제약을 어기는 행 */
function ddlWanted(version: number, d: DdlShape): Wanted {
  if (!d.complete || d.blocked) return {}
  const out: Wanted = {}
  if (d.asSelect) out.result = { key: `${version}␟result␟␟${d.asSelect}`, kind: 'result', sql: d.asSelect, with: null }
  const slot = d.table
  if (slot?.kind !== 'table' || d.issue) return out
  out.base = tableRequest(version, slot, null, null)
  const table = slot.table.name
  if (d.kind === 'ADD_COLUMN') {
    const addColumn = { table, ...(d.defaultValue ? { defaultValue: d.defaultValue } : {}) }
    out.ddl = { key: `${version}␟addColumn␟${JSON.stringify(addColumn)}`, kind: 'addColumn', addColumn }
  }
  const c = d.constraint ?? (d.kind === 'INDEX' && d.unique ? { kind: 'UNIQUE' as const, columns: d.target, check: null, refTable: null, refColumns: [] } : null)
  if (c) {
    const constraint: ConstraintRequest = {
      table,
      kind: c.kind,
      columns: c.columns,
      ...(c.check ? { check: c.check } : {}),
      ...(c.refTable ? { refTable: c.refTable, refColumns: c.refColumns } : {}),
    }
    out.ddl = { key: `${version}␟constraint␟${JSON.stringify(constraint)}`, kind: 'constraint', constraint }
  }
  return out
}

function tableRequest(version: number, slot: TableSlot, call: string | null, withText: string | null): Request {
  if (!slot.subquery) return { key: `${version}␟table␟${slot.table.name}`, kind: 'table', table: slot.table.name }
  const filter: SampleFilter = { alias: call, subquery: slot.subquery, ...(withText ? { with: withText } : {}) }
  return { key: `${version}␟table␟${slot.table.name}␟${JSON.stringify(filter)}`, kind: 'table', table: slot.table.name, filter }
}

/** 조인 하나를 서버의 FROM 항목으로 */
export const fromItem = (j: JoinShape): FromItem => {
  const slot = j.table as TableSlot
  return {
    table: slot.table.name,
    ...(slot.subquery ? { subquery: slot.subquery } : {}),
    alias: j.call,
    kind: j.cross ? 'CROSS' : j.kind,
    ...(j.cross ? {} : { on: j.cond! }),
  }
}

/**
 * 기준 테이블에 joins를 차례로 이은 조인 요청. 마지막 조인이 오른쪽, 그 앞은 prior.
 * 모두 짝을 정할 수 있을 때만(아니면 null).
 */
function joinRequest(shape: Select, joins: JoinShape[]): JoinSampleRequest | null {
  const base = shape.base
  if (base.kind !== 'table' || joins.length === 0 || !joins.every(joinReady)) return null
  const last = joins[joins.length - 1]
  const right = last.table as TableSlot
  const prior = joins.slice(0, -1)
  return {
    ...(shape.with ? { with: shape.with } : {}),
    left: base.table.name,
    ...(base.subquery ? { leftSubquery: base.subquery } : {}),
    leftAlias: shape.baseCall,
    ...(prior.length > 0 ? { prior: prior.map(fromItem) } : {}),
    right: right.table.name,
    ...(right.subquery ? { rightSubquery: right.subquery } : {}),
    rightAlias: last.call,
    ...(last.cross ? { cross: true } : { on: last.cond! }),
  }
}

/** GROUP BY·행 개수 제한 요청의 FROM 부분(조인이 있으면 이은 것 모두) */
function fromPart(shape: Select, join: JoinSampleRequest | null, alias: string | null) {
  const base = shape.base as TableSlot
  if (!join || !shape.join) {
    return {
      ...(shape.with ? { with: shape.with } : {}),
      left: base.table.name,
      ...(base.subquery ? { leftSubquery: base.subquery } : {}),
      leftAlias: alias,
    }
  }
  const { where: _w, orderBy: _o, select: _s, ...rest } = join
  return { ...rest, joinKind: shape.join.kind }
}

function requestsFor(shape: QueryShape, version: number): Wanted {
  if (shape.state === 'ddl') return ddlWanted(version, shape)
  if (shape.state === 'merge') return mergeWanted(version, shape)
  if (shape.state === 'insertMulti') return insertMultiWanted(version, shape)
  if (shape.state === 'dml') {
    // 끝까지 썼고 위험한 단어가 없을 때만. 실행하지 않고 같은 조건의 조회로 묻는다.
    if (!shape.complete || shape.blocked || shape.table.kind !== 'table') return {}
    const dml: DmlPreviewRequest = {
      kind: shape.kind,
      table: shape.table.table.name,
      alias: shape.call,
      ...(shape.where ? { where: shape.where.text } : {}),
      ...(shape.kind === 'UPDATE' ? { sets: shape.sets } : {}),
      ...(shape.kind === 'INSERT' && shape.columns.length > 0 ? { columns: shape.columns } : {}),
      ...(shape.kind === 'INSERT' && shape.select ? { select: shape.select } : {}),
      ...(shape.kind === 'INSERT' && !shape.select ? { values: shape.values } : {}),
      ...(shape.sql ? { sql: shape.sql } : {}),
    }
    return { preview: { key: `${version}␟dml␟${JSON.stringify(dml)}`, kind: 'dml', dml } }
  }
  // 다 쓴 SELECT는 무엇이든 문장 전체를 DB가 실행한 최종 결과를 묻는다.
  // 첫 테이블이 실제 테이블(WITH로 만든 이름이 아님)이면 그 자리를 함께 둔다. 데이터를 나눠 계산할 때만 쓴다.
  const headOf = (r: ResultShape): ResultHead | undefined => {
    if (!r.head || shape.state !== 'select' || shape.base.kind !== 'table' || shape.base.cte) return undefined
    const written = r.sql.slice(r.head.start, r.head.end).replace(/^"|"$/g, '')
    return written.toUpperCase() === shape.base.table.name.toUpperCase() ? r.head : undefined
  }
  const resultOf = (r: ResultShape | null, withText: string | null): Request | undefined => {
    if (!r || r.blocked || !r.sql.trim()) return undefined
    // 다 쓰지 않은 것 같아도 입력이 오래 멈추면 DB가 판정한다(틀렸으면 그 오류, 맞으면 결과).
    if (!r.complete) return { key: `${version}␟result␟${withText ?? ''}␟${r.sql}`, kind: 'result', sql: r.sql, with: withText, slow: true }
    const head = headOf(r)
    return { key: `${version}␟result␟${withText ?? ''}␟${r.sql}`, kind: 'result', sql: r.sql, with: withText, ...(head ? { head } : {}) }
  }
  // 데이터를 바꿀 수 있는 단어가 있어 실행하지 않는 문장: 입력이 멈추면 DB에 해석만 시킨다(틀렸으면 그 오류)
  const parsedOf = (r: ResultShape | null, withText: string | null): Request | undefined => {
    if (!r || !r.blocked || !r.sql.trim()) return undefined
    const sql = withText ? `${withText}\n${r.sql}` : r.sql
    return { key: `${version}␟parse␟${sql}`, kind: 'parse', sql, slow: true }
  }
  if (shape.state === 'setop') {
    if (shape.blocked) return { parsed: parsedOf({ ...shape.result, blocked: shape.blocked }, shape.with) }
    if (!shape.complete) return { result: resultOf({ ...shape.result, complete: false }, shape.with) }
    const setop: SetOpRequest = { ...(shape.with ? { with: shape.with } : {}), branches: shape.branches.map((b) => b.sql), whole: shape.whole }
    return { setop: { key: `${version}␟setop␟${JSON.stringify(setop)}`, kind: 'setop', setop } }
  }
  if (shape.state === 'query') return { result: resultOf(shape.result, shape.with), parsed: parsedOf(shape.result, shape.with) }
  if (shape.state !== 'select') return {}
  const out: Wanted = { result: resultOf(shape.result, shape.with), parsed: parsedOf(shape.result, shape.with) }
  const h = shape.hierarchy
  if (h && h.complete && !h.blocked && h.sql) {
    const w = shape.with
    const stats = `SELECT COUNT(*) AS "N", MAX("SQLP_LEVEL") AS "D", COUNT(CASE WHEN "SQLP_LEVEL" = 1 THEN 1 END) AS "R" FROM (\n${h.sql}\n) "SQLP_H"`
    out.hierarchy = { key: `${version}␟hier␟${w ?? ''}␟${h.sql}`, kind: 'result', sql: h.sql, with: w, rows: HIERARCHY_ROWS }
    out.hierarchyStats = { key: `${version}␟result␟${w ?? ''}␟${stats}`, kind: 'result', sql: stats, with: w }
  }
  const withPart = shape.with ? { with: shape.with } : {}
  const base = shape.base
  if (base.kind === 'table') out.base = tableRequest(version, base, shape.baseCall, shape.with)
  const j = shape.join
  const joins = [...shape.prior, ...(j ? [j] : [])]
  const joinReq = joinRequest(shape, joins)
  if (j && j.table.kind === 'table') {
    out.right = tableRequest(version, j.table, j.call, shape.with)
    if (joinReq) out.join = { key: `${version}␟join␟${JSON.stringify(joinReq)}`, kind: 'join', join: joinReq }
  }
  // 셋 이상 이을 때 마지막 조건을 쓰는 중이면 그 앞까지 이은 결과를 왼쪽에 놓는다.
  if (shape.prior.length > 0 && !joinReq) {
    const chain = joinRequest(shape, shape.prior)
    if (chain) out.chain = { key: `${version}␟join␟${JSON.stringify(chain)}`, kind: 'join', join: chain }
  }
  // WHERE·ORDER BY: 완성된 것 같고 막히지 않은 것만 DB에 판정을 묻는다. 둘 중 끝난 것만 보낸다.
  // JOIN이 있으면 조건까지 완성돼야 한다.
  const w = shape.where
  const whereReady = !!w && w.complete && !w.blocked && !w.unsupported && !!w.text
  const o = shape.order
  const orderReady = !!o && o.complete && !o.blocked && !o.issue && !o.unresolved && o.items.length > 0
  // GROUP BY·DISTINCT가 있으면 ORDER BY는 그룹(중복을 뺀 행)의 순서다. 대표 행의 순위로는 묻지 않는다.
  // ROWNUM은 ORDER BY보다 먼저 자르므로 대표 행은 읽은 순서 그대로 둔다.
  const orderRows = orderReady && !shape.group && !shape.distinct && shape.limit?.syntax !== 'ROWNUM'
  if ((whereReady || orderRows) && base.kind === 'table') {
    const call = (whereReady ? w!.baseCall : null) ?? o?.call ?? null
    if (!j) {
      const filter = {
        ...(whereReady ? { where: w!.text } : {}),
        alias: call,
        ...(orderRows ? { orderBy: o!.items } : {}),
        ...(base.subquery ? { subquery: base.subquery } : {}),
        ...withPart,
      }
      out.filtered = {
        key: `${version}␟table␟${base.table.name}␟${JSON.stringify(filter)}`,
        kind: 'table',
        table: base.table.name,
        filter,
      }
    } else if (joinReq) {
      const join = { ...joinReq, ...(whereReady ? { where: w!.text } : {}), ...(orderRows ? { orderBy: o!.items } : {}) }
      out.filtered = { key: `${version}␟join␟${JSON.stringify(join)}`, kind: 'join', join }
    }
  }
  // GROUP BY: 기준을 다 썼고, WHERE를 썼다면 WHERE도 끝났을 때. HAVING은 끝났을 때만 함께 보낸다.
  // DISTINCT는 SELECT 컬럼을 기준으로, 집계 없이 모은 것과 같다.
  const sel = shape.output
  const selReady = !!sel && sel.complete && !sel.blocked && sel.items.length > 0
  const g: GroupShape | null =
    shape.group ??
    (shape.distinct && sel && selReady
      ? { keys: sel.items.map((i) => i.expr), sets: null, aggregates: [], having: null, complete: true, blocked: null, implicit: false, call: sel.call, joinCall: sel.joinCall }
      : null)
  const whereWaiting = !!w && (!w.complete || !!w.blocked || !!w.unsupported)
  if (g && g.complete && !g.blocked && !whereWaiting && base.kind === 'table' && (!j || joinReq)) {
    const call = g.call ?? (whereReady ? w!.baseCall : null) ?? null
    const having = g.having && g.having.complete && !g.having.blocked && g.having.text ? g.having.text : null
    // 그룹(또는 DISTINCT로 중복을 뺀 결과)을 자르는 행 개수 제한. 다 썼을 때만 보낸다.
    const gl = g.limit ?? (shape.distinct ? shape.limit : null)
    const groupLimit =
      gl && gl.complete && !gl.issue && gl.syntax !== 'ROWNUM'
        ? { count: gl.count, offset: gl.offset, ...(gl.percent ? { percent: true } : {}), ...(gl.ties ? { ties: true } : {}) }
        : null
    const group: GroupSampleRequest = {
      ...fromPart(shape, joinReq, call),
      ...(whereReady ? { where: w!.text } : {}),
      groupBy: g.keys,
      aggregates: g.aggregates,
      ...(having ? { having } : {}),
      ...(orderReady && distinctOrderInSelect(shape) ? { orderBy: o!.items } : {}),
      ...(g.sets ? { groupingSets: g.sets.groups } : {}),
      ...(g.windows?.length ? { windows: g.windows.map((w) => w.expr) } : {}),
      ...(g.distinctOn?.length ? { distinctOn: g.distinctOn } : {}),
      ...(groupLimit ? { limit: groupLimit } : {}),
    }
    out.grouped = { key: `${version}␟group␟${JSON.stringify(group)}`, kind: 'group', group }
  }

  // 결과 쪽(계산 컬럼, 행 개수 제한): WHERE·ORDER BY를 쓰는 중이면 끝날 때까지 기다린다. JOIN은 조건까지.
  const joinDone = !j || !!joinReq
  const rowsSettled = !whereWaiting && base.kind === 'table' && joinDone && !shape.group && !shape.distinct
  const select = sel ? sel.items.map((i) => i.expr) : []
  const lim = shape.limit
  if (lim && lim.complete && sel && selReady && rowsSettled && (!o || orderReady) && base.kind === 'table') {
    const limit: LimitSampleRequest = {
      ...fromPart(shape, joinReq, sel.call),
      ...(whereReady ? { where: w!.text } : {}),
      ...(orderReady ? { orderBy: o!.items } : {}),
      select,
      count: lim.count,
      offset: lim.offset,
      syntax: lim.syntax,
      ...(lim.percent ? { percent: true } : {}),
      ...(lim.ties ? { ties: true } : {}),
    }
    out.limited = { key: `${version}␟limit␟${JSON.stringify(limit)}`, kind: 'limit', limit }
  } else if (
    (!lim || shape.distinct) && sel && selReady && !sel.unsupported && sel.window && sel.window.complete &&
    (rowsSettled || (shape.distinct && !shape.group && !whereWaiting && base.kind === 'table' && joinDone))
  ) {
    // 분석 함수는 대표 행 몇 개가 아니라 전체 결과로 계산해야 값이 맞다.
    // DISTINCT가 있어도 분석 함수는 중복을 빼기 전 행으로 먼저 계산하므로 같은 요청이다(행 개수 제한은 중복을 뺀 뒤에 건다).
    const win: WindowSampleRequest = {
      ...fromPart(shape, joinReq, sel.call),
      ...(whereReady ? { where: w!.text } : {}),
      select,
      partitionBy: sel.window.partition,
      windowOrder: sel.window.order,
    }
    out.windowed = { key: `${version}␟window␟${JSON.stringify(win)}`, kind: 'window', window: win }
  } else if (
    // 계층 쿼리의 SELECT 식(LEVEL·SYS_CONNECT_BY_PATH 등)은 CONNECT BY 없이 계산할 수 없다. 값은 계층 표에서 본다.
    !lim && !shape.hierarchy && sel && selReady && !sel.unsupported && !sel.window && sel.items.some((i) => i.computed) && rowsSettled && base.kind === 'table'
  ) {
    if (!j) {
      const filter: SampleFilter = {
        ...(whereReady ? { where: w!.text } : {}),
        alias: sel.call,
        ...(orderRows ? { orderBy: o!.items } : {}),
        select,
        ...(base.subquery ? { subquery: base.subquery } : {}),
        ...withPart,
      }
      out.projected = {
        key: `${version}␟table␟${base.table.name}␟${JSON.stringify(filter)}`,
        kind: 'table',
        table: base.table.name,
        filter,
      }
    } else if (joinReq) {
      const join: JoinSampleRequest = {
        ...joinReq,
        ...(whereReady ? { where: w!.text } : {}),
        ...(orderRows ? { orderBy: o!.items } : {}),
        select,
      }
      out.projected = { key: `${version}␟join␟${JSON.stringify(join)}`, kind: 'join', join }
    }
  }
  return out
}

const IDLE = { status: 'idle' } as const
const LOADING = { status: 'loading' } as const

/**
 * 캔버스에 놓을 대표 행을 불러온다.
 * 입력이 SAMPLE_DELAY_MS 멈춘 뒤 아직 없는 것만 묻고, 받은 것은 키별로 기억한다.
 * 늦게 온 옛 응답은 자기 키에만 저장되므로 지금 화면을 덮지 않는다.
 */
/** 실패한 요청. 시간 초과면 timeout을 붙인다(화면이 데이터를 나눠 다시 계산한다). */
function failed(e: unknown): { status: 'error'; error: string; timeout?: boolean } {
  const error = e instanceof Error ? e.message : String(e)
  return (e as { timeout?: unknown } | null)?.timeout === true ? { status: 'error', error, timeout: true } : { status: 'error', error }
}

/** 첫 테이블을 쓰는 요청에 구간 번호를 붙인다(조인으로 잇는 테이블 자체의 표본은 그대로). */
function withChunk(w: Wanted, chunk: number | null): Wanted {
  if (chunk === null) return w
  const add = (r: Request | undefined) =>
    r && (r.kind === 'table' || r.kind === 'join' || r.kind === 'group' || r.kind === 'limit' || r.kind === 'window' || (r.kind === 'result' && r.head))
      ? { ...r, chunk, key: `${r.key}␟chunk${chunk}` }
      : r
  return {
    ...w,
    base: add(w.base),
    join: add(w.join),
    filtered: add(w.filtered),
    grouped: add(w.grouped),
    preview: add(w.preview),
    projected: add(w.projected),
    limited: add(w.limited),
    chain: add(w.chain),
    windowed: add(w.windowed),
    result: add(w.result),
  }
}

/** 최종 결과(문장 전체·집합 연산)를 펼친 행 수로 묻는다. 행 수가 키에 들어가 접으면 처음 것을 그대로 쓴다. */
function withResultRows(w: Wanted, rows: number | null): Wanted {
  if (rows === null) return w
  const result = w.result && w.result.kind === 'result' ? { ...w.result, rows, key: `${w.result.key}␟rows${rows}` } : w.result
  const setop =
    w.setop && w.setop.kind === 'setop'
      ? { ...w.setop, setop: { ...w.setop.setop, resultRows: rows }, key: `${w.setop.key}␟rows${rows}` }
      : w.setop
  return { ...w, result, setop }
}

/**
 * DISTINCT만 쓴 문장에서 ORDER BY 기준이 모두 SELECT 항목인지.
 * SELECT에 없는 기준은 DB마다 뜻이 달라(오라클은 거절, DuckDB는 받아들임) 중복을 뺀 결과의 순서로 묻지 않고 최종 결과 표로 본다.
 */
export function distinctOrderInSelect(shape: QueryShape): boolean {
  if (shape.state !== 'select' || !shape.distinct || shape.group || !shape.order || !shape.output) return true
  const norm = (e: string) => e.replace(/\s+/g, '').toUpperCase()
  const outs = new Set(shape.output.items.map((i) => norm(i.expr)))
  return shape.order.items.every((it) => outs.has(norm(it.expr)))
}

export function useSamples(
  shape: QueryShape,
  enabled: boolean,
  version: number,
  subqueries: ReadonlyMap<string, Load<SubquerySample>> = NO_SUBQUERIES,
  /** 데이터를 나눠 계산할 때 첫 테이블의 구간 번호(0부터). null이면 전체로 계산한다. */
  chunk: number | null = null,
  /** 최종 결과를 펼쳐 볼 행 수. null이면 처음대로(앞의 몇 행만) 묻는다. */
  resultRows: number | null = null,
): Samples {
  type Any = { ok: boolean } | TableSample | JoinSample | GroupSample | DmlPreview | LimitSample | SetOpSample | WindowSample | SubquerySample | AddColumnPreview | ConstraintPreview | MergePreview | InsertMultiPreview
  const [cache, setCache] = useState<ReadonlyMap<string, Load<Any>>>(() => new Map())
  const inflight = useRef(new Set<string>())
  const wanted = withResultRows(withChunk(requestsFor(shape, version), chunk), resultRows)
  const keys = [wanted.base, wanted.right, wanted.join, wanted.filtered, wanted.grouped, wanted.preview, wanted.projected, wanted.limited, wanted.chain, wanted.setop, wanted.windowed, wanted.result, wanted.hierarchy, wanted.hierarchyStats, wanted.parsed, wanted.ddl, wanted.change].filter(
    (r): r is Request => !!r,
  )
  const missing = keys.filter((r) => !cache.has(r.key))
  const missingSignature = missing.map((r) => r.key).join('\n')

  useEffect(() => {
    if (!enabled || missing.length === 0) return
    const ask = (list: Request[]) => {
      for (const r of list) {
        if (inflight.current.has(r.key)) continue
        inflight.current.add(r.key)
        const promise: Promise<Any> =
          r.kind === 'parse'
            ? parseSql(r.sql)
            : r.kind === 'result'
            ? r.chunk !== undefined && r.head
              ? sampleSubquery(r.sql, r.with, r.rows ?? undefined, { index: r.chunk, head: r.head })
              : r.rows
              ? sampleSubquery(r.sql, r.with, r.rows)
              : sampleSubquery(r.sql, r.with)
            : r.kind === 'setop'
            ? sampleSetOp(r.setop)
            : r.kind === 'window'
            ? (r.chunk !== undefined ? sampleWindow(r.window, r.chunk) : sampleWindow(r.window))
            : r.kind === 'join'
            ? (r.chunk !== undefined ? sampleJoin(r.join, r.chunk) : sampleJoin(r.join))
            : r.kind === 'limit'
              ? (r.chunk !== undefined ? sampleLimit(r.limit, r.chunk) : sampleLimit(r.limit))
              : r.kind === 'dml'
              ? previewDml(r.dml)
              : r.kind === 'addColumn'
              ? previewAddColumn(r.addColumn)
              : r.kind === 'constraint'
              ? previewConstraint(r.constraint)
              : r.kind === 'merge'
              ? previewMerge(r.merge)
              : r.kind === 'insertMulti'
              ? previewInsertMulti(r.insertMulti)
              : r.kind === 'group'
              ? (r.chunk !== undefined ? sampleGroup(r.group, r.chunk) : sampleGroup(r.group))
              : r.chunk !== undefined
                ? sampleTable(r.table, r.filter, r.chunk)
                : r.filter
                  ? sampleTable(r.table, r.filter)
                  : sampleTable(r.table)
        promise
          .then((data) => setCache((prev) => new Map(prev).set(r.key, { status: 'ready', data })))
          .catch((e: unknown) =>
            setCache((prev) => new Map(prev).set(r.key, failed(e))),
          )
          .finally(() => inflight.current.delete(r.key))
      }
    }
    const fast = missing.filter((r) => !r.slow)
    const slow = missing.filter((r) => r.slow)
    const timers = [
      fast.length ? setTimeout(() => ask(fast), SAMPLE_DELAY_MS) : null,
      slow.length ? setTimeout(() => ask(slow), JUDGE_DELAY_MS) : null,
    ]
    return () => timers.forEach((t) => t && clearTimeout(t))
    // missing의 내용은 missingSignature로 대신 비교한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, missingSignature])

  // 데이터가 바뀌면(version) 옛 기억을 버린다.
  useEffect(() => {
    setCache((prev) => {
      const prefix = `${version}␟`
      const kept = [...prev].filter(([k]) => k.startsWith(prefix))
      return kept.length === prev.size ? prev : new Map(kept)
    })
  }, [version])

  const read = <T,>(r: Request | undefined): Load<T> =>
    !enabled || !r ? IDLE : ((cache.get(r.key) as Load<T> | undefined) ?? LOADING)
  return {
    base: read<TableSample>(wanted.base),
    right: read<TableSample>(wanted.right),
    join: read<JoinSample>(wanted.join),
    filtered: read<TableSample | JoinSample>(wanted.filtered),
    grouped: read<GroupSample>(wanted.grouped),
    preview: read<DmlPreview>(wanted.preview),
    projected: read<TableSample | JoinSample>(wanted.projected),
    limited: read<LimitSample>(wanted.limited),
    chain: read<JoinSample>(wanted.chain),
    subqueries,
    setop: read<SetOpSample>(wanted.setop),
    windowed: read<WindowSample>(wanted.windowed),
    result: read<SubquerySample>(wanted.result),
    hierarchy: read<SubquerySample>(wanted.hierarchy),
    hierarchyStats: read<SubquerySample>(wanted.hierarchyStats),
    ddl: read<AddColumnPreview | ConstraintPreview>(wanted.ddl),
    change: read<MergePreview | InsertMultiPreview>(wanted.change),
    parsed: read<{ ok: boolean }>(wanted.parsed),
    pending: enabled && missing.length > 0,
  }
}

const NO_SUBQUERIES: ReadonlyMap<string, Load<SubquerySample>> = new Map()

/**
 * 서브쿼리를 따로 실행해 본다(인라인 뷰의 컬럼, WHERE의 IN·EXISTS 결과).
 * useSamples와 같이 입력이 멈춘 뒤에 묻고, 받은 것은 서브쿼리 글자별로 기억한다.
 */
export function useSubqueries(items: SubqueryToRun[], enabled: boolean, version: number): ReadonlyMap<string, Load<SubquerySample>> {
  const [cache, setCache] = useState<ReadonlyMap<string, Load<SubquerySample>>>(() => new Map())
  const inflight = useRef(new Set<string>())
  const key = (id: string) => `${version}␟${id}`
  const byId = new Map(items.map((it) => [subqueryKey(it.with, it.sql), it]))
  const unique = [...byId.keys()]
  const missing = unique.filter((id) => !cache.has(key(id)))
  const missingSignature = missing.join('\n␟␟\n')

  useEffect(() => {
    if (!enabled || missing.length === 0) return
    const timer = setTimeout(() => {
      for (const id of missing) {
        const k = key(id)
        if (inflight.current.has(k)) continue
        inflight.current.add(k)
        const it = byId.get(id)!
        sampleSubquery(it.sql, it.with)
          .then((data) => setCache((prev) => new Map(prev).set(k, { status: 'ready', data })))
          .catch((e: unknown) =>
            setCache((prev) => new Map(prev).set(k, { status: 'error', error: e instanceof Error ? e.message : String(e) })),
          )
          .finally(() => inflight.current.delete(k))
      }
    }, SAMPLE_DELAY_MS)
    return () => clearTimeout(timer)
    // missing의 내용은 missingSignature로 대신 비교한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, missingSignature, version])

  useEffect(() => {
    setCache((prev) => {
      const prefix = `${version}␟`
      const kept = [...prev].filter(([k]) => k.startsWith(prefix))
      return kept.length === prev.size ? prev : new Map(kept)
    })
  }, [version])

  const signature = unique.join('\n␟␟\n')
  return useMemo(() => {
    const out = new Map<string, Load<SubquerySample>>()
    if (!enabled) return out
    for (const id of signature ? signature.split('\n␟␟\n') : []) out.set(id, cache.get(`${version}␟${id}`) ?? LOADING)
    return out
  }, [cache, signature, enabled, version])
}

/** 따로 실행할 서브쿼리와 그 앞에 붙일 WITH 절 */
export type SubqueryToRun = { sql: string; with: string | null }

/** 따로 실행해 볼 서브쿼리: 컬럼을 모르는 인라인 뷰·WITH 이름, WHERE 속 상관 없는 서브쿼리 */
export function subqueriesToRun(shape: QueryShape): SubqueryToRun[] {
  if (shape.state !== 'select') return []
  const out: string[] = []
  const slots = [shape.base, ...shape.prior.map((j) => j.table), ...(shape.join ? [shape.join.table] : [])]
  for (const s of slots) if (s.kind === 'derived' && s.closed) out.push(s.sql)
  for (const s of slots) if (s.kind === 'table' && s.subquery) out.push(s.subquery)
  for (const q of shape.where?.subqueries ?? []) if (!q.correlated) out.push(q.sql)
  return out.slice(0, 6).map((sql) => ({ sql, with: shape.with }))
}

/** 실행해 본 인라인 뷰의 컬럼(readShape에 넘긴다) */
/** 계층 쿼리에서 보여 줄 앞쪽 행 수 */
export const HIERARCHY_ROWS = 30

export function derivedColumns(results: ReadonlyMap<string, Load<SubquerySample>>): ReadonlyMap<string, { name: string; type: string }[]> {
  const out = new Map<string, { name: string; type: string }[]>()
  for (const [sql, load] of results) {
    if (load.status === 'ready') out.set(sql, load.data.columns.map((name) => ({ name, type: '' })))
  }
  return out
}
