import type { Plan, PlanNode } from '../api'
import './PlanView.css'

const num = (n: number) => n.toLocaleString('ko-KR')
/** 행이 이만큼 많은 테이블을 전체 읽으며 거르면 인덱스를 생각해 볼 만하다 */
const MANY_ROWS = 1000

/** 아래 단계의 비용을 뺀 그 단계만의 비용(오라클의 비용은 아래 단계를 포함한다) */
function ownCost(node: PlanNode, nodes: PlanNode[]): number | null {
  if (node.cost === null) return null
  const below = nodes.filter((n) => n.parent === node.id).reduce((a, n) => a + (n.cost ?? 0), 0)
  return Math.max(0, node.cost - below)
}

const label = (n: PlanNode) => (n.object ? `${n.operation} ${n.object}` : n.operation)

/** 실행 계획: 실행하지 않고 DB가 세운 계획을 나무 순서로 */
export default function PlanView({ plan, sql }: { plan: Plan; sql: string }) {
  const nodes = plan.nodes
  const full = nodes.filter((n) => n.access === 'FULL')
  const index = nodes.filter((n) => n.access === 'INDEX')
  const total = plan.costs ? Math.max(0, ...nodes.filter((n) => n.parent === null).map((n) => n.cost ?? 0)) : 0
  const own = new Map(nodes.map((n) => [n.id, ownCost(n, nodes)]))
  const heaviest = plan.costs && total > 0 ? [...nodes].sort((a, b) => (own.get(b.id) ?? 0) - (own.get(a.id) ?? 0))[0] : null
  const maxRows = plan.estimates ? Math.max(1, ...nodes.map((n) => n.rows ?? 0)) : 1
  const share = (n: PlanNode) => (plan.costs && total > 0 ? (own.get(n.id) ?? 0) / total : plan.estimates ? (n.rows ?? 0) / maxRows : 0)
  const scans = plan.estimates ? full.filter((n) => n.object && n.detail?.includes('조건') && (n.rows ?? 0) >= MANY_ROWS) : []

  return (
    <section className="plan-view" aria-label="실행 계획">
      <div className="plan-summary" role="status">
        <span>실행하지 않고 DB가 세운 계획입니다.</span>
        {plan.costs && <span>전체 비용 {num(total)}</span>}
        <span>
          테이블 전체 읽기 {full.length}곳 · 인덱스 {index.length}곳
        </span>
        {heaviest && (
          <span>
            가장 무거운 단계: {label(heaviest)} (비용 {num(own.get(heaviest.id) ?? 0)}, {Math.round(((own.get(heaviest.id) ?? 0) / total) * 100)}%)
          </span>
        )}
        {!plan.costs && !plan.estimates && <span>이 DB는 비용과 예상 행 수를 알려 주지 않습니다. 테이블을 어떤 순서로, 어떻게 읽는지만 보입니다.</span>}
      </div>
      {scans.map((n) => (
        <p key={n.id} className="plan-tip">
          {n.object} 테이블을 전체 읽으며 조건으로 거릅니다(예상 {num(n.rows ?? 0)}행). 조건에 쓴 컬럼에 인덱스가 있으면 필요한 행만 찾아 읽을 수
          있습니다.
        </p>
      ))}
      <table className="plan-table">
        <thead>
          <tr>
            <th scope="col">단계</th>
            <th scope="col">대상</th>
            <th scope="col">읽는 방법</th>
            {plan.estimates && <th scope="col">예상 행</th>}
            {plan.costs && <th scope="col">비용</th>}
          </tr>
        </thead>
        <tbody>
          {nodes.map((n) => (
            <tr key={n.id} className={heaviest?.id === n.id ? 'heaviest' : undefined}>
              <td className="plan-op" style={{ paddingLeft: `${n.depth * 16}px` }}>
                <span className="plan-name">{n.operation}</span>
                {n.detail && <span className="plan-detail">{n.detail}</span>}
              </td>
              <td className="plan-object">{n.object}</td>
              <td>
                {n.access === 'FULL' && <span className="plan-badge full">전체 읽기</span>}
                {n.access === 'INDEX' && <span className="plan-badge index">인덱스</span>}
              </td>
              {plan.estimates && <td className="num">{n.rows === null ? '' : num(n.rows)}</td>}
              {plan.costs && (
                <td className="num">
                  <span className="plan-bar" style={{ width: `${Math.round(share(n) * 100)}%` }} aria-hidden="true" />
                  <span>{n.cost === null ? '' : num(n.cost)}</span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {plan.text && (
        <details className="plan-text">
          <summary>DB가 준 원문</summary>
          <pre>{plan.text}</pre>
        </details>
      )}
      <details className="plan-text">
        <summary>계획을 본 문장</summary>
        <pre>{sql}</pre>
      </details>
    </section>
  )
}
