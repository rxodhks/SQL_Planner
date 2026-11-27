import type { CellValue, Diagnosis, ValueCount } from '../api'
import type { Load } from './useSamples'

const n = (rows: number) => `${rows.toLocaleString('ko-KR')}행`

/** 값을 SQL에서 보이는 모양으로: 글자는 작은따옴표, NULL은 NULL */
function shown(value: CellValue): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'string') return `'${value}'`
  return String(value)
}

const list = (values: ValueCount[]) => values.map((v) => `${shown(v.value)} ${n(v.rows)}`).join(', ')

/** 비교한 값이 글자였는지: 숫자만 있으면 숫자로 쓴 값으로 본다 */
const literal = (value: string) => (/^-?\d+(\.\d+)?$/.test(value) ? value : `'${value}'`)

/** 최종 결과가 0행일 때 어느 단계(FROM·JOIN·WHERE 조건)에서 행이 다 빠졌는지 */
export function EmptyDiagnosis({ load }: { load: Load<Diagnosis> }) {
  return (
    <section className="empty-diagnosis" aria-label="왜 0행인가요?">
      <h3>왜 0행인가요?</h3>
      {load.status === 'loading' || load.status === 'idle' ? (
        <p className="live-wait">어디서 행이 빠졌는지 찾는 중…</p>
      ) : load.status === 'error' ? (
        <p className="live-info">어디서 행이 빠졌는지 찾지 못했습니다: {load.error}</p>
      ) : (
        <Found d={load.data} />
      )}
    </section>
  )
}

function Found({ d }: { d: Diagnosis }) {
  const emptyStep = d.steps.findIndex((s) => s.rows === 0)
  const culprit = emptyStep >= 0 ? -1 : d.conditions.findIndex((c) => c.after === 0)
  const notes: string[] = []
  if (emptyStep === 0) notes.push(`${d.steps[0].label} 테이블에 행이 없습니다`)
  else if (emptyStep > 0) notes.push(`${d.steps[emptyStep].label}에서 짝이 맞는 행이 없어 0행이 됩니다. ON 조건의 두 컬럼 값이 실제로 같은지 확인하세요`)
  else if (culprit >= 0) {
    const c = d.conditions[culprit]
    notes.push(c.alone === 0 ? '이 조건 하나만 걸어도 0행입니다' : `이 조건만 걸면 ${n(c.alone)}이지만, 앞 조건들과 함께 걸면 남는 행이 없습니다`)
    const h = d.hint
    if (h && h.condition === culprit && c.alone === 0) {
      const value = literal(h.value)
      if (h.near.length > 0) notes.push(`${h.column}에 ${value}는 없지만, 대소문자·앞뒤 공백만 다른 값이 있습니다: ${list(h.near)}`)
      else if (h.common.length > 0) notes.push(`${h.column}에 ${value}는 없습니다. 자주 나오는 값: ${list(h.common)}`)
    }
  } else if (d.conditions.length > 0) {
    notes.push(`WHERE까지는 ${n(d.conditions[d.conditions.length - 1].after)}이 남습니다. 그 뒤 단계(GROUP BY·HAVING·FETCH 등)에서 0행이 됩니다`)
  } else {
    notes.push(`FROM·JOIN까지는 ${n(d.steps[d.steps.length - 1].rows)}이 남습니다. 그 뒤 단계(GROUP BY·HAVING·FETCH 등)에서 0행이 됩니다`)
  }
  const mark = <span className="culprit-mark"> ← 여기서 모두 빠짐</span>
  return (
    <>
      <ol>
        {d.steps.map((s, i) => (
          <li key={`s${i}`} className={i === emptyStep ? 'culprit' : undefined}>
            <code>{s.label}</code>
            <span className="rows">{n(s.rows)}</span>
            {i === emptyStep && mark}
          </li>
        ))}
        {d.conditions.map((c, i) => (
          <li key={`c${i}`} className={i === culprit ? 'culprit' : undefined}>
            <code>
              {i === 0 ? 'WHERE' : 'AND'} {c.text}
            </code>
            <span className="rows">{n(c.after)}</span>
            {i === culprit && mark}
          </li>
        ))}
      </ol>
      {notes.map((t) => (
        <p key={t} className="live-info">
          {t}
        </p>
      ))}
    </>
  )
}
