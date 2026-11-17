import { useRef, useState } from 'react'
import type { TableInfo } from '../api'
import { CSV_ACCEPT } from '../columnTypes'
import './TableList.css'

type Props = {
  tables: TableInfo[] | null
  error?: string | null
  onFile: (file: File) => void
}

export default function TableList({ tables, error, onFile }: Props) {
  const [open, setOpen] = useState<Set<string>>(new Set())
  const fileInput = useRef<HTMLInputElement>(null)

  function toggle(name: string) {
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  return (
    <>
      <div className="tables-head">
        <h2 className="panel-title">테이블</h2>
        {tables && <span className="muted tables-count">{tables.length}개</span>}
        <div className="spacer" />
        <button className="icon-btn" aria-label="CSV 불러오기" onClick={() => fileInput.current?.click()}>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M7 2v10M2 7h10" />
          </svg>
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={CSV_ACCEPT}
          aria-label="CSV 파일 선택"
          className="sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) onFile(file)
            e.target.value = ''
          }}
        />
      </div>

      {error && <p className="placeholder">{error}</p>}
      {tables && tables.length === 0 && (
        <p className="placeholder">테이블이 없습니다. CSV를 끌어다 놓거나 CREATE TABLE로 만드세요</p>
      )}

      {tables && tables.length > 0 && (
        <ul className="tables">
          {tables.map((t) => {
            const expanded = open.has(t.name)
            return (
              <li key={t.name}>
                <button className="table-name" aria-expanded={expanded} onClick={() => toggle(t.name)}>
                  <svg
                    aria-hidden="true"
                    className={expanded ? 'chevron open' : 'chevron'}
                    width="10"
                    height="10"
                    viewBox="0 0 10 10"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="M3.5 2l3 3-3 3" />
                  </svg>
                  {t.name}
                </button>
                {expanded && (
                  <ul className="columns">
                    {t.columns.map((c) => (
                      <li key={c.name}>
                        <span>{c.name}</span>
                        <span className="muted">{c.type}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
