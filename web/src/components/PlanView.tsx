import type { CellValue, Plan } from '../api'
import './PlanView.css'

/** DB가 쓰는 값 이름의 뜻(머리글에 마우스를 올리면 보인다). 머리글 자체는 DB의 이름 그대로 둔다. */
const MEANING: Record<string, string> = {
  Id: '단계 번호',
  Operation: '단계(DB가 쓰는 이름)',
  Name: '대상 테이블·인덱스',
  Starts: '이 단계를 시작한 횟수',
  'E-Rows': 'DB가 어림한 행 수',
  'A-Rows': '실제로 나온 행 수',
  'A-Time(µs)': '실제로 걸린 시간(마이크로초, 아래 단계 포함)',
  Cost: '옵티마이저 비용',
  operator_cardinality: '실제로 나온 행 수',
  'Estimated Cardinality': 'DB가 어림한 행 수',
  operator_rows_scanned: '실제로 읽은 행 수',
  operator_timing: '실제로 걸린 시간(초)',
}

/** 값은 DB가 준 그대로 글자로(자릿수 쉼표도 넣지 않는다). 없으면 비워 둔다. */
const shown = (v: CellValue | undefined) => (v === null || v === undefined ? '' : String(v))

/** 문장을 실제로 실행해 DB가 쓴 실행 계획을, DB가 준 이름과 값 그대로 */
export default function PlanView({ plan, sql }: { plan: Plan; sql: string }) {
  const table = plan.nodes.length > 0
  return (
    <section className="plan-view" aria-label="실행 계획">
      <div className="plan-summary" role="status">
        <span>
          문장을 실제로 실행해 DB가 쓴 실행 계획입니다 · <code>{plan.source}</code>
        </span>
        {plan.rolledBack && <span>데이터를 바꾸는 문장이라 실행한 뒤 되돌렸습니다</span>}
        {plan.notes.map((n) => (
          <span key={n}>{n}</span>
        ))}
      </div>
      {table ? (
        <>
          <table className="plan-table">
            <thead>
              <tr>
                {['Id', 'Operation', 'Name', ...plan.columns].map((c) => (
                  <th key={c} scope="col" title={MEANING[c]}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {plan.nodes.map((n) => (
                <tr key={n.id}>
                  <td className="num">{n.id}</td>
                  <td className="plan-op" style={{ paddingLeft: `${n.depth * 16}px` }}>
                    <span className="plan-name">{n.operation}</span>
                    {n.predicates.map((p) => (
                      <span key={p} className="plan-detail">
                        {p}
                      </span>
                    ))}
                  </td>
                  <td className="plan-object">{n.object ?? ''}</td>
                  {plan.columns.map((c) => (
                    <td key={c} className="num">
                      {shown(n.values[c])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <details className="plan-text">
            <summary>DB가 준 원문</summary>
            <pre>{plan.text}</pre>
          </details>
        </>
      ) : (
        <pre className="plan-raw">{plan.text}</pre>
      )}
      <details className="plan-text">
        <summary>계획을 본 문장</summary>
        <pre>{sql}</pre>
      </details>
    </section>
  )
}
