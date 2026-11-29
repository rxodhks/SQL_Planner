import type { CellValue } from '../api'
import type { TraceSource, TraceView } from './trace'
import type { Load } from './useSamples'

const show = (v: CellValue) => (v === null ? 'NULL' : String(v))

/** 서버가 한 번에 읽는 줄 수(TraceService.ROWS) */
const READ_ROWS = 500

function Source({ part }: { part: TraceSource }) {
  return (
    <div className="live-table trace-part">
      <div className="live-table-name">
        <span className="combined-title">
          {part.name} {part.call !== part.name && <span className="alias">{part.call}</span>}
        </span>
      </div>
      {part.rows.length > 0 && (
        <table aria-label={`${part.name} 출처 행`}>
          <thead>
            <tr>
              {part.columns.map((c, i) => (
                <th key={`${c}-${i}`} scope="col" title={c}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {part.rows.map((cells, r) => (
              <tr key={r} className="tone-plain">
                {cells.map((v, i) => (
                  <td key={i} className={v === null ? 'null' : typeof v === 'number' ? 'num' : undefined} title={show(v)}>
                    {show(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {part.more > 0 && <p className="live-info">외 {part.more.toLocaleString('ko-KR')}행</p>}
      {part.padded > 0 && part.rows.length === 0 && <p className="live-info">짝이 없어 NULL로 채워진 행입니다(바깥 조인)</p>}
    </div>
  )
}

/** 최종 결과의 한 행이 어느 테이블의 어느 행에서 왔는지 */
export default function RowTraceView({ index, grouped, load }: { index: number; grouped: boolean; load: Load<TraceView> }) {
  return (
    <section className="row-trace" aria-label="행 추적">
      <h3>
        이 행은 어디서 왔나요? <span className="alias">결과 {index + 1}번째 행</span>
      </h3>
      {load.status === 'loading' || load.status === 'idle' ? (
        <p className="live-wait">어느 테이블의 어느 행에서 왔는지 찾는 중…</p>
      ) : load.status === 'error' ? (
        <p className="live-info">출처를 찾지 못했습니다: {load.error}</p>
      ) : load.data.matches === 0 ? (
        <p className="live-info">
          이 행에 해당하는 줄을 찾지 못했습니다.{' '}
          {load.data.truncated
            ? `정렬 기준이 없으면 순서가 달라질 수 있어 앞쪽 ${READ_ROWS}줄만 읽은 데서는 없었습니다. ORDER BY를 쓰면 찾을 수 있습니다`
            : '그 사이 데이터가 바뀌었을 수 있습니다'}
        </p>
      ) : (
        <>
          {grouped && <p className="live-info">이 그룹을 이룬 {load.data.matches.toLocaleString('ko-KR')}줄{load.data.truncated ? ` (앞쪽 ${READ_ROWS}줄만 읽음)` : ''}</p>}
          {!grouped && load.data.matches > 1 && (
            <p className="live-info">같은 값을 내는 줄이 {load.data.matches.toLocaleString('ko-KR')}개 있어 출처 행을 모두 보여 줍니다</p>
          )}
          <div className="trace-parts">
            {load.data.parts.map((p, i) => (
              <Source key={`${p.name}-${i}`} part={p} />
            ))}
          </div>
        </>
      )}
    </section>
  )
}
