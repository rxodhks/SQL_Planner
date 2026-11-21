import { useEffect } from 'react'
import './ConfirmRun.css'

export type Risk = { line: number; text: string }

/** 되돌릴 수 없거나 모든 행을 바꾸는 문장을 실행하기 전에 한 번 묻는다. 기본 선택은 취소. */
export default function ConfirmRun({ items, onAnswer }: { items: Risk[]; onAnswer: (run: boolean) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onAnswer(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onAnswer])
  return (
    <div className="confirm-overlay">
      <div className="confirm-run" role="alertdialog" aria-modal="true" aria-label="실행 확인" aria-describedby="confirm-run-list">
        <h2>되돌리기 어려운 문장입니다</h2>
        <ul id="confirm-run-list">
          {items.map((it) => (
            <li key={`${it.line}-${it.text}`}>
              <span className="where">{`${it.line}줄 `}</span>
              {it.text}
            </li>
          ))}
        </ul>
        <div className="confirm-actions">
          <button className="btn" autoFocus onClick={() => onAnswer(false)}>
            취소
          </button>
          <button className="btn danger" onClick={() => onAnswer(true)}>
            그래도 실행
          </button>
        </div>
      </div>
    </div>
  )
}
