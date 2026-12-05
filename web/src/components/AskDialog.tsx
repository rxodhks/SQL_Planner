import { useEffect, useRef, useState } from 'react'
import './ConfirmRun.css'

export type AskField = {
  label: string
  /** 칸 앞에 붙는 표시(예: &, &&, :) */
  mark?: string
  /** 칸 아래 작은 설명 */
  help?: string
  initial?: string
  /** 입력이 보이지 않게(ACCEPT … HIDE) */
  hidden?: boolean
  /** 틀리면 이유, 맞으면 null */
  check?: (value: string) => string | null
}

/** 실행 전에 값을 묻는 창(치환 변수·바인드 변수·ACCEPT). 물은 순서대로 값을 돌려주고, 취소하면 null */
export default function AskDialog({
  title,
  heading,
  note,
  fields,
  onAnswer,
}: {
  title: string
  heading?: string
  note: string
  fields: AskField[]
  onAnswer: (values: string[] | null) => void
}) {
  const [values, setValues] = useState(() => fields.map((f) => f.initial ?? ''))
  const [problem, setProblem] = useState<string | null>(null)
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  useEffect(() => {
    inputs.current[0]?.focus()
    inputs.current[0]?.select()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAnswer(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onAnswer])
  const submit = () => {
    for (let i = 0; i < fields.length; i++) {
      const why = fields[i].check?.(values[i]) ?? null
      if (why) {
        setProblem(why)
        inputs.current[i]?.focus()
        return
      }
    }
    onAnswer(values)
  }
  return (
    <div className="confirm-overlay">
      <form
        className="confirm-run"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <h2>{heading ?? title}</h2>
        {note && <p className="muted">{note}</p>}
        {fields.map((f, i) => (
          <label key={i} className="subst-field">
            <span>
              {f.mark ?? ''}
              {f.label}
            </span>
            <input
              ref={(el) => {
                inputs.current[i] = el
              }}
              aria-label={f.label}
              type={f.hidden ? 'password' : 'text'}
              value={values[i]}
              onChange={(e) => {
                setProblem(null)
                setValues((v) => v.map((x, k) => (k === i ? e.target.value : x)))
              }}
              onKeyDown={(e) => {
                // 마지막 칸이 아니면 Enter는 다음 칸으로
                if (e.key === 'Enter' && i < fields.length - 1) {
                  e.preventDefault()
                  inputs.current[i + 1]?.focus()
                }
              }}
            />
            {f.help && <small className="muted">{f.help}</small>}
          </label>
        ))}
        {problem && (
          <p role="alert" className="live-error">
            {problem}
          </p>
        )}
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
