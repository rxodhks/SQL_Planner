import { useCallback, useEffect, useMemo, useState } from 'react'
import { type CellValue, type SubquerySample, type Trace, traceRow } from '../api'
import { traceTarget, traceView, type TraceView } from './trace'
import type { Load } from './useSamples'

export type RowTrace = {
  /** 이 문장은 행을 눌러 추적할 수 없다면 그 이유 */
  reason: string | null
  /** 최종 결과의 행을 눌러 추적할 수 있다 */
  available: boolean
  /** 눌린 행의 위치(최종 결과 표에서 0부터). 없으면 null */
  selected: number | null
  select: (index: number | null) => void
  /** 눌린 행의 값 */
  row: CellValue[] | null
  grouped: boolean
  /** 눌린 행이 있을 때만: DB가 돌려준 줄에서 고른 출처 */
  load: Load<TraceView> | null
}

/**
 * 최종 결과의 한 행을 누르면 그 행이 어느 테이블의 어느 행에서 왔는지 DB에 묻는다.
 * 같은 문장·같은 데이터(version)면 다시 묻지 않고, 문장·데이터가 바뀌면 눌러 둔 행을 놓는다.
 * 데이터를 나눠 계산하는 중이면(결과가 일부 구간뿐) 묻지 않는다.
 */
export function useRowTrace(
  shape: Parameters<typeof traceTarget>[0],
  result: Load<SubquerySample> | undefined,
  enabled: boolean,
  version: number,
): RowTrace {
  const ready = enabled && result?.status === 'ready' && !result.data.chunk ? result.data : null
  const target = useMemo(() => (ready ? traceTarget(shape, ready.columns) : null), [ready, shape])
  const real = target && 'request' in target ? target : null
  const reason = target && 'reason' in target ? target.reason : null
  const key = real ? `${version}␟${JSON.stringify(real.request)}␟${ready?.columns.join('␞')}` : null

  const [pick, setPick] = useState<{ key: string; index: number } | null>(null)
  const selected = key && pick && pick.key === key && ready && pick.index < ready.rows.length ? pick.index : null
  const row = selected !== null && ready ? ready.rows[selected] : null
  const select = useCallback(
    (index: number | null) => setPick(index === null || !key ? null : { key, index }),
    [key],
  )

  // 받은 줄은 같은 문장·데이터인 동안 다른 행을 눌러도 다시 쓴다
  const [asked, setAsked] = useState<{ key: string; load: Load<Trace> } | null>(null)
  const wanted = selected !== null && !!real
  const have = asked?.key === key
  useEffect(() => {
    // 행을 누르기 전에는 묻지 않는다
    if (!key || !real || !wanted || have) return
    let live = true
    // 무엇을 돌려받든(던지거나 약속이 아니거나 비어 있어도) 화면이 깨지지 않게 오류 상태로 받는다
    Promise.resolve()
      .then(() => traceRow(real.request))
      .then(
        (data) =>
          live && setAsked({ key, load: data ? { status: 'ready', data } : { status: 'error', error: '서버가 답하지 않았습니다' } }),
        (e: unknown) => live && setAsked({ key, load: { status: 'error', error: e instanceof Error ? e.message : String(e) } }),
      )
    return () => {
      live = false
    }
    // 요청은 key가 담는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, wanted, have])

  let load: Load<TraceView> | null = null
  if (wanted && real && row) {
    const got = have ? asked.load : { status: 'loading' as const }
    load = got.status === 'ready' ? { status: 'ready', data: traceView(got.data, real.at, row) } : got.status === 'error' ? got : { status: 'loading' }
  }
  return { reason, available: !!real, selected, select, row, grouped: !!real?.grouped, load }
}
