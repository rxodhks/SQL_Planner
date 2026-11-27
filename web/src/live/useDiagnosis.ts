import { useEffect, useMemo, useState } from 'react'
import { type Diagnosis, diagnoseEmpty, type SubquerySample } from '../api'
import { diagnoseRequest } from './diagnose'
import type { QueryShape } from './queryShape'
import type { Load } from './useSamples'

/**
 * 최종 결과가 0행이면 어느 단계에서 행이 다 빠졌는지 DB에 묻는다.
 * 같은 문장·같은 데이터(version)면 한 번만 묻는다. 데이터를 나눠 계산하는 중이면(0행이 그 구간뿐일 수 있다) 묻지 않는다.
 * 0행이 아니거나 물을 수 없는 문장이면 undefined.
 */
export function useEmptyDiagnosis(
  shape: QueryShape,
  result: Load<SubquerySample> | undefined,
  enabled: boolean,
  version: number,
): Load<Diagnosis> | undefined {
  const empty = result?.status === 'ready' && result.data.total === 0 && !result.data.chunk
  const request = useMemo(() => (enabled && empty ? diagnoseRequest(shape) : null), [enabled, empty, shape])
  const key = request ? `${version}␟${JSON.stringify(request)}` : null
  const [state, setState] = useState<{ key: string; load: Load<Diagnosis> } | null>(null)

  useEffect(() => {
    if (!key || !request) return
    let live = true
    // 무엇을 돌려받든(던지거나 약속이 아니거나 비어 있어도) 화면이 깨지지 않게 오류 상태로 받는다
    Promise.resolve()
      .then(() => diagnoseEmpty(request))
      .then(
        (data) =>
          live &&
          setState({ key, load: data ? { status: 'ready', data } : { status: 'error', error: '서버가 답하지 않았습니다' } }),
        (e: unknown) => live && setState({ key, load: { status: 'error', error: e instanceof Error ? e.message : String(e) } }),
      )
    return () => {
      live = false
    }
    // key가 request와 version을 모두 담는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  if (!key) return undefined
  return state?.key === key ? state.load : { status: 'loading' }
}
