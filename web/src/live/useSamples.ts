import { useEffect, useRef, useState } from 'react'
import {
  previewDml,
  sampleGroup,
  sampleJoin,
  sampleLimit,
  sampleTable,
  type DmlPreview,
  type DmlPreviewRequest,
  type GroupSample,
  type GroupSampleRequest,
  type JoinSample,
  type JoinSampleRequest,
  type LimitSample,
  type LimitSampleRequest,
  type SampleFilter,
  type TableSample,
} from '../api'
import type { GroupShape, QueryShape } from './queryShape'

/** 입력이 이만큼 멈추면 값을 물어본다. 테이블이 나타나는 것은 기다리지 않는다. */
export const SAMPLE_DELAY_MS = 150

export type Load<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: string }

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
}

type Request =
  | { key: string; kind: 'table'; table: string; filter?: SampleFilter }
  | { key: string; kind: 'join'; join: JoinSampleRequest }
  | { key: string; kind: 'group'; group: GroupSampleRequest }
  | { key: string; kind: 'dml'; dml: DmlPreviewRequest }
  | { key: string; kind: 'limit'; limit: LimitSampleRequest }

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
}

function requestsFor(shape: QueryShape, version: number): Wanted {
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
    }
    return { preview: { key: `${version}␟dml␟${JSON.stringify(dml)}`, kind: 'dml', dml } }
  }
  if (shape.state !== 'select') return {}
  const out: Wanted = {}
  const table = (name: string): Request => ({ key: `${version}␟table␟${name}`, kind: 'table', table: name })
  if (shape.base.kind === 'table') out.base = table(shape.base.table.name)
  const j = shape.join
  if (j && j.table.kind === 'table') {
    out.right = table(j.table.table.name)
    if (j.on && shape.base.kind === 'table') {
      const join = { left: shape.base.table.name, right: j.table.table.name, leftColumn: j.on.left, rightColumn: j.on.right }
      out.join = { key: `${version}␟join␟${JSON.stringify(join)}`, kind: 'join', join }
    }
  }
  // WHERE·ORDER BY: 완성된 것 같고 막히지 않은 것만 DB에 판정을 묻는다. 둘 중 끝난 것만 보낸다.
  // JOIN이 있으면 ON까지 완성돼야 한다.
  const w = shape.where
  const whereReady = !!w && w.complete && !w.blocked && !w.unsupported && !!w.text
  const o = shape.order
  const orderReady = !!o && o.complete && !o.blocked && !o.issue && o.items.length > 0
  // GROUP BY·DISTINCT가 있으면 ORDER BY는 그룹(중복을 뺀 행)의 순서다. 대표 행의 순위로는 묻지 않는다.
  // ROWNUM은 ORDER BY보다 먼저 자르므로 대표 행은 읽은 순서 그대로 둔다.
  const orderRows = orderReady && !shape.group && !shape.distinct && shape.limit?.syntax !== 'ROWNUM'
  if ((whereReady || orderRows) && shape.base.kind === 'table') {
    const call = (whereReady ? w!.baseCall : null) ?? o?.call ?? null
    const joinCall = (whereReady ? w!.joinCall : null) ?? o?.joinCall ?? null
    if (!j) {
      const filter = { ...(whereReady ? { where: w!.text } : {}), alias: call, ...(orderRows ? { orderBy: o!.items } : {}) }
      out.filtered = {
        key: `${version}␟table␟${shape.base.table.name}␟${JSON.stringify(filter)}`,
        kind: 'table',
        table: shape.base.table.name,
        filter,
      }
    } else if (out.join?.kind === 'join') {
      const join = { ...out.join.join, ...(whereReady ? { where: w!.text } : {}), leftAlias: call, rightAlias: joinCall, ...(orderRows ? { orderBy: o!.items } : {}) }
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
      ? { keys: sel.items.map((i) => i.expr), aggregates: [], having: null, complete: true, blocked: null, implicit: false, call: sel.call, joinCall: sel.joinCall }
      : null)
  const whereWaiting = !!w && (!w.complete || !!w.blocked || !!w.unsupported)
  if (g && g.complete && !g.blocked && !whereWaiting && shape.base.kind === 'table') {
    const call = g.call ?? (whereReady ? w!.baseCall : null) ?? null
    const having = g.having && g.having.complete && !g.having.blocked && g.having.text ? g.having.text : null
    let group: GroupSampleRequest | null = null
    const common = {
      ...(whereReady ? { where: w!.text } : {}),
      groupBy: g.keys,
      aggregates: g.aggregates,
      ...(having ? { having } : {}),
      ...(orderReady ? { orderBy: o!.items } : {}),
    }
    if (!j) {
      group = { left: shape.base.table.name, leftAlias: call, ...common }
    } else if (out.join?.kind === 'join') {
      group = {
        left: shape.base.table.name,
        right: out.join.join.right,
        leftColumn: out.join.join.leftColumn,
        rightColumn: out.join.join.rightColumn,
        joinKind: j.kind,
        leftAlias: call,
        rightAlias: g.joinCall ?? (whereReady ? w!.joinCall : null) ?? null,
        ...common,
      }
    }
    if (group) out.grouped = { key: `${version}␟group␟${JSON.stringify(group)}`, kind: 'group', group }
  }

  // 결과 쪽(계산 컬럼, 행 개수 제한): WHERE·ORDER BY를 쓰는 중이면 끝날 때까지 기다린다. JOIN은 ON까지.
  const joinReady = !j || out.join?.kind === 'join'
  const rowsSettled = !whereWaiting && shape.base.kind === 'table' && joinReady && !shape.group && !shape.distinct
  const select = sel ? sel.items.map((i) => i.expr) : []
  const lim = shape.limit
  if (lim && lim.complete && sel && selReady && rowsSettled && (!o || orderReady) && shape.base.kind === 'table') {
    const joinReq = out.join?.kind === 'join' ? out.join.join : null
    const limit: LimitSampleRequest = {
      left: shape.base.table.name,
      leftAlias: sel.call,
      ...(j && joinReq
        ? { right: joinReq.right, leftColumn: joinReq.leftColumn, rightColumn: joinReq.rightColumn, joinKind: j.kind, rightAlias: sel.joinCall }
        : {}),
      ...(whereReady ? { where: w!.text } : {}),
      ...(orderReady ? { orderBy: o!.items } : {}),
      select,
      count: lim.count,
      offset: lim.offset,
      syntax: lim.syntax,
    }
    out.limited = { key: `${version}␟limit␟${JSON.stringify(limit)}`, kind: 'limit', limit }
  } else if (!lim && sel && selReady && !sel.unsupported && sel.items.some((i) => i.computed) && rowsSettled && shape.base.kind === 'table') {
    if (!j) {
      const filter: SampleFilter = { ...(whereReady ? { where: w!.text } : {}), alias: sel.call, ...(orderRows ? { orderBy: o!.items } : {}), select }
      out.projected = {
        key: `${version}␟table␟${shape.base.table.name}␟${JSON.stringify(filter)}`,
        kind: 'table',
        table: shape.base.table.name,
        filter,
      }
    } else if (out.join?.kind === 'join') {
      const join: JoinSampleRequest = {
        ...out.join.join,
        ...(whereReady ? { where: w!.text } : {}),
        leftAlias: sel.call,
        rightAlias: sel.joinCall,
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
export function useSamples(shape: QueryShape, enabled: boolean, version: number): Samples {
  const [cache, setCache] = useState<ReadonlyMap<string, Load<TableSample | JoinSample | GroupSample | DmlPreview | LimitSample>>>(() => new Map())
  const inflight = useRef(new Set<string>())
  const wanted = requestsFor(shape, version)
  const keys = [wanted.base, wanted.right, wanted.join, wanted.filtered, wanted.grouped, wanted.preview, wanted.projected, wanted.limited].filter(
    (r): r is Request => !!r,
  )
  const missing = keys.filter((r) => !cache.has(r.key))
  const missingSignature = missing.map((r) => r.key).join('\n')

  useEffect(() => {
    if (!enabled || missing.length === 0) return
    const timer = setTimeout(() => {
      for (const r of missing) {
        if (inflight.current.has(r.key)) continue
        inflight.current.add(r.key)
        const promise: Promise<TableSample | JoinSample | GroupSample | DmlPreview | LimitSample> =
          r.kind === 'join'
            ? sampleJoin(r.join)
            : r.kind === 'limit'
              ? sampleLimit(r.limit)
              : r.kind === 'dml'
              ? previewDml(r.dml)
              : r.kind === 'group'
              ? sampleGroup(r.group)
              : r.filter
                ? sampleTable(r.table, r.filter)
                : sampleTable(r.table)
        promise
          .then((data) => setCache((prev) => new Map(prev).set(r.key, { status: 'ready', data })))
          .catch((e: unknown) =>
            setCache((prev) => new Map(prev).set(r.key, { status: 'error', error: e instanceof Error ? e.message : String(e) })),
          )
          .finally(() => inflight.current.delete(r.key))
      }
    }, SAMPLE_DELAY_MS)
    return () => clearTimeout(timer)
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
  }
}
