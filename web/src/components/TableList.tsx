import { useRef, useState } from 'react'
import type { TableInfo } from '../api'
import { groupOf, type Groups } from '../graph'
import { CSV_ACCEPT } from '../columnTypes'
import './TableList.css'

type Props = {
  tables: TableInfo[] | null
  groups?: Groups
  selected?: string | null
  error?: string | null
  onFile: (file: File) => void
  onSelect?: (table: string) => void
  /** 펼친 테이블의 '프로필 보기' */
  onProfile?: (table: string) => void
}

export default function TableList({ tables, groups, selected = null, error, onFile, onSelect, onProfile }: Props) {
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

  const byName = new Map((tables ?? []).map((t) => [t.name, t]))
  const sections = groups ?? { groups: [], alone: (tables ?? []).map((t) => t.name) }
  const linked = new Set(groups ? groupOf(selected, groups) : [])

  // 컴포넌트가 아니라 그리는 함수: 안에서 컴포넌트를 정의하면 매번 새로 마운트되어 포커스를 잃는다.
  function item(name: string) {
    const t = byName.get(name)
    if (!t) return null
    const expanded = open.has(name)
    const classes = ['table-name']
    if (linked.has(name)) classes.push('linked')
    return (
      <li key={name}>
        <button
          className={classes.join(' ')}
          aria-expanded={expanded}
          aria-current={selected === name ? 'true' : undefined}
          onClick={() => {
            toggle(name)
            onSelect?.(name)
          }}
        >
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
          {name}
        </button>
        {expanded && (
          <ul className="columns">
            {t.columns.map((c) => (
              <li key={c.name}>
                <span>{c.name}</span>
                <span className="muted">{c.type}</span>
              </li>
            ))}
            {onProfile && (
              <li>
                <button className="profile-open" onClick={() => onProfile(name)}>
                  프로필 보기
                </button>
              </li>
            )}
          </ul>
        )}
      </li>
    )
  }

  function sectionsView() {
    return (
      <>
        {sections.groups.map((group) => (
          <section className="table-section" key={group.join('|')}>
            <h3 className="section-title">연결된 묶음 · {group.length}</h3>
            <ul className="tables">
              {group.map((name) => item(name))}
            </ul>
          </section>
        ))}
        {sections.alone.length > 0 && (
          <section className="table-section">
            {sections.groups.length > 0 && <h3 className="section-title">연결 없음 · {sections.alone.length}</h3>}
            <ul className="tables">
              {sections.alone.map((name) => item(name))}
            </ul>
          </section>
        )}
      </>
    )
  }

  return (
    <>
      <div className="tables-head win-head">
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

      {tables && tables.length > 0 && sectionsView()}
    </>
  )
}
