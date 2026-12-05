import { useEffect, useRef, useState } from 'react'
import type { Ask } from '../editor/substitution'
import './ConfirmRun.css'

/** 치환 변수(&이름) 값을 묻는다. 물은 순서대로 값을 돌려주고, 취소하면 null */
export default function SubstitutionDialog({ asks, onAnswer }: { asks: Ask[]; onAnswer: (values: string[] | null) => void }) {
  const [values, setValues] = useState(() => asks.map(() => ''))
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  useEffect(() => {
    inputs.current[0]?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAnswer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onAnswer])
  const repeated = (name: string) => asks.filter((a) => a.name.toUpperCase() === name.toUpperCase() && !a.sticky).length > 1
  const label = (a: Ask) => (repeated(a.name) && !a.sticky ? `${a.name} (${a.nth}번째)` : a.name)
  return (
    <div className="confirm-overlay">
      <form
        className="confirm-run"
        role="dialog"
        aria-modal="true"
        aria-label="치환 변수 입력"
        onSubmit={(e) => {
          e.preventDefault()
          onAnswer(values)
        }}
      >
        <h2>치환 변수 값 입력</h2>
        <p className="muted">입력한 글이 SQL에 그대로 들어갑니다(SQL*Plus·SQL Developer와 같음). 글자 값이면 SQL에 따옴표를 쓰세요.</p>
        {asks.map((a, i) => (
          <label key={i} className="subst-field">
            <span>
              {a.sticky ? '&&' : '&'}
              {label(a)}
            </span>
            <input
              ref={(el) => {
                inputs.current[i] = el
              }}
              aria-label={label(a)}
              value={values[i]}
              onChange={(e) => setValues((v) => v.map((x, k) => (k === i ? e.target.value : x)))}
              onKeyDown={(e) => {
                // 마지막 칸이 아니면 Enter는 다음 칸으로
                if (e.key === 'Enter' && i < asks.length - 1) {
                  e.preventDefault()
                  inputs.current[i + 1]?.focus()
                }
              }}
            />
            {a.sticky && <small className="muted">&&{a.name}: 이번 실행 뒤에도 이 값을 씁니다</small>}
          </label>
        ))}
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={() => onAnswer(null)}>
            취소
          </button>
          <button type="submit" className="btn btn-primary">
            실행
          </button>
        </div>
      </form>
    </div>
  )
}
