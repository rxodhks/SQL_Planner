import { useEffect, useRef, useState } from 'react'
import { sampleJoin, sampleTable, type JoinSample, type JoinSampleRequest, type SampleFilter, type TableSample } from '../api'
import type { QueryShape } from './queryShape'

/** 입력이 이만큼 멈추면 값을 물어본다. 테이블이 나타나는 것은 기다리지 않는다. */
export const SAMPLE_DELAY_MS = 150

export type Load<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: string }

/** filtered: WHERE·ORDER BY를 DB가 판정한 대표 행. JOIN이 완성됐으면 JoinSample, 아니면 TableSample. */
export type Samples = {
  base: Load<TableSample>
  right: Load<TableSample>
  join: Load<JoinSample>
  filtered: Load<TableSample | JoinSample>
}

type Request =
  | { key: string; kind: 'table'; table: string; filter?: SampleFilter }
  | { key: string; kind: 'join'; join: JoinSampleRequest }

/** 지금 화면에 필요한 요청들. 키에 version을 넣어 데이터가 바뀌면 새로 묻는다. */
type Wanted = { base?: Request; right?: Request; join?: Request; filtered?: Request }

function requestsFor(shape: QueryShape, version: number): Wanted {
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
  const whereReady = !!w && w.complete && !w.blocked && !!w.text
  const o = shape.order
  const orderReady = !!o && o.complete && !o.blocked && !o.issue && o.items.length > 0
  if ((whereReady || orderReady) && shape.base.kind === 'table') {
    const call = (whereReady ? w!.baseCall : null) ?? o?.call ?? null
    const joinCall = (whereReady ? w!.joinCall : null) ?? o?.joinCall ?? null
    if (!j) {
      const filter = { ...(whereReady ? { where: w!.text } : {}), alias: call, ...(orderReady ? { orderBy: o!.items } : {}) }
      out.filtered = {
        key: `${version}␟table␟${shape.base.table.name}␟${JSON.stringify(filter)}`,
        kind: 'table',
        table: shape.base.table.name,
        filter,
      }
    } else if (out.join?.kind === 'join') {
      const join = { ...out.join.join, ...(whereReady ? { where: w!.text } : {}), leftAlias: call, rightAlias: joinCall, ...(orderReady ? { orderBy: o!.items } : {}) }
      out.filtered = { key: `${version}␟join␟${JSON.stringify(join)}`, kind: 'join', join }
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
  const [cache, setCache] = useState<ReadonlyMap<string, Load<TableSample | JoinSample>>>(() => new Map())
  const inflight = useRef(new Set<string>())
  const wanted = requestsFor(shape, version)
  const keys = [wanted.base, wanted.right, wanted.join, wanted.filtered].filter((r): r is Request => !!r)
  const missing = keys.filter((r) => !cache.has(r.key))
  const missingSignature = missing.map((r) => r.key).join('\n')

  useEffect(() => {
    if (!enabled || missing.length === 0) return
    const timer = setTimeout(() => {
      for (const r of missing) {
        if (inflight.current.has(r.key)) continue
        inflight.current.add(r.key)
        const promise: Promise<TableSample | JoinSample> =
          r.kind === 'join' ? sampleJoin(r.join) : r.filter ? sampleTable(r.table, r.filter) : sampleTable(r.table)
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
  }
}
