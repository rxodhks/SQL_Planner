import type { CellValue, QueryResult } from '../api'
import './ResultGrid.css'

export type ResultState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; result: QueryResult }

const nf = new Intl.NumberFormat('ko-KR')

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}초`
}

function Cell({ value }: { value: CellValue }) {
  if (value === null) {
    return <td className="null">NULL</td>
  }
  return <td className={typeof value === 'number' ? 'num' : undefined}>{String(value)}</td>
}

export default function ResultGrid({ state }: { state: ResultState }) {
  if (state.kind === 'idle') {
    return <p className="result-message">쿼리를 실행하면 결과가 여기에 표시됩니다</p>
  }
  if (state.kind === 'running') {
    return <p className="result-message">실행 중…</p>
  }
  if (state.kind === 'error') {
    return (
      <p role="alert" className="result-error">
        {state.message}
      </p>
    )
  }

  const { result } = state
  if (result.columns.length === 0) {
    const count = result.updateCount ?? 0
    return (
      <p className="result-message">
        {count > 0 ? `${nf.format(count)}행이 변경되었습니다` : '실행되었습니다'}
        <span className="result-time"> · {seconds(result.elapsedMs)}</span>
      </p>
    )
  }

  return (
    <div className="result">
      <div className="result-summary">
        <span>
          {nf.format(result.rows.length)}행 · {seconds(result.elapsedMs)}
        </span>
        {result.truncated && <span className="result-note">처음 1,000행만 표시합니다</span>}
      </div>
      <div className="result-scroll">
        <table className="grid">
          <thead>
            <tr>
              <th scope="col" className="rownum">
                #
              </th>
              {result.columns.map((c, i) => (
                <th scope="col" key={i}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, r) => (
              <tr key={r}>
                <td className="rownum">{r + 1}</td>
                {row.map((v, i) => (
                  <Cell key={i} value={v} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {result.rows.length === 0 && <p className="result-message">결과가 없습니다</p>}
      </div>
    </div>
  )
}
