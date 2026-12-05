import type { CellValue, Comparison } from '../api'
import './CompareView.css'

const count = (n: number) => n.toLocaleString('ko-KR')
const show = (v: CellValue) => (v === null ? 'NULL' : String(v))

/** 두 조회 결과의 비교(DB가 전체 행으로 센 값) */
export default function CompareView({ comparison: c, baseTitle, otherTitle }: { comparison: Comparison; baseTitle: string; otherTitle: string }) {
  const onlyBase = c.baseRows - c.same
  const onlyOther = c.otherRows - c.same
  const equal = c.differentGroups === 0
  const renamed = c.columns.map((name, i) => (name !== c.otherColumns[i] ? `${name} → ${c.otherColumns[i]}` : null)).filter((x) => x)
  return (
    <section className="compare-view" aria-label="결과 비교">
      <p className={equal ? 'compare-verdict same' : 'compare-verdict differ'}>{equal ? '두 결과가 같습니다' : '두 결과가 다릅니다'}</p>
      <p className="compare-counts">
        기준({baseTitle}) {count(c.baseRows)}행 · 비교({otherTitle}) {count(c.otherRows)}행 · 같은 행 {count(c.same)}행
        {!equal && (
          <>
            {' '}
            · <span className="only-base-text">기준에만 {count(onlyBase)}행</span> · <span className="only-other-text">비교에만 {count(onlyOther)}행</span>
          </>
        )}
      </p>
      <p className="compare-note">DB가 전체 행으로 비교했습니다(행 순서는 보지 않음) · {count(c.elapsedMs)}ms</p>
      {renamed.length > 0 && <p className="compare-note">컬럼 이름이 다릅니다({renamed.join(', ')}). 이름이 아니라 순서로 맞춰 비교했습니다</p>}
      {!equal && (
        <>
          {c.truncated && (
            <p className="compare-note">
              다른 행 {count(c.differentGroups)}가지 중 앞쪽 {count(c.rows.length)}가지만 보여 줍니다
            </p>
          )}
          <div className="compare-scroll">
            <table className="compare-table" aria-label="다른 행">
              <thead>
                <tr>
                  {c.columns.map((name, i) => (
                    <th key={i} scope="col">
                      {name}
                    </th>
                  ))}
                  <th scope="col" className="num">
                    기준
                  </th>
                  <th scope="col" className="num">
                    비교
                  </th>
                </tr>
              </thead>
              <tbody>
                {c.rows.map((r, i) => (
                  <tr key={i} className={r.other === 0 ? 'only-base' : r.base === 0 ? 'only-other' : 'count-differs'}>
                    {r.values.map((v, k) => (
                      <td key={k} className={v === null ? 'null' : typeof v === 'number' ? 'num' : undefined} title={show(v)}>
                        {show(v)}
                      </td>
                    ))}
                    <td className="num">{count(r.base)}</td>
                    <td className="num">{count(r.other)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
