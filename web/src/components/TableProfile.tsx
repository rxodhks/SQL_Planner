import { Fragment, useEffect, useState } from 'react'
import { type CellValue, profileTable, profileValues, type ProfileValues, type TableProfile } from '../api'
import './TableProfile.css'

type Load<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'error'; error: string }

const count = (n: number) => n.toLocaleString('ko-KR')
const show = (v: CellValue) => (v === null ? '' : String(v))
/** 앞뒤 공백이 있으면 보이도록 따옴표로 감싼다 */
const padded = (v: string) => (v !== v.trim() ? `'${v}'` : v)
const quoted = (v: CellValue) => (v === null ? 'NULL' : `'${String(v)}'`)

/** 비율. 0이 아닌데 아주 작으면 0%로 보이지 않게, 전체가 아닌데 100%로 보이지 않게 */
function percent(part: number, total: number): string {
  if (total <= 0 || part <= 0) return '0%'
  if (part >= total) return '100%'
  const p = (part / total) * 100
  if (p < 0.1) return '0.1% 미만'
  if (p < 10) return `${p.toFixed(1)}%`
  const r = Math.round(p)
  return r >= 100 ? '99.9% 초과' : `${r}%`
}

function useLoad<T>(key: string, ask: () => Promise<T>, enabled = true): Load<T> | null {
  const [state, setState] = useState<{ key: string; load: Load<T> } | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    Promise.resolve()
      .then(ask)
      .then(
        (data) => live && setState({ key, load: { status: 'ready', data } }),
        (e: unknown) => live && setState({ key, load: { status: 'error', error: e instanceof Error ? e.message : String(e) } }),
      )
    return () => {
      live = false
    }
    // 묻는 내용은 key가 담는다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled])
  if (!enabled) return null
  return state?.key === key ? state.load : { status: 'loading' }
}

function TopValues({ table, column, version }: { table: string; column: string; version: number }) {
  const load = useLoad<ProfileValues>(`${version}␟${table}␟${column}`, () => profileValues(table, column))
  if (!load || load.status === 'loading') return <p className="profile-wait">자주 나오는 값을 세는 중…</p>
  if (load.status === 'error') return <p className="profile-error">자주 나오는 값을 세지 못했습니다: {load.error}</p>
  const { values, groups, rows, text } = load.data
  const shown = values.reduce((s, v) => s + v.count, 0)
  return (
    <>
      <ul className="profile-values" aria-label={`${column} 자주 나오는 값`}>
        {values.map((v, i) => (
          <li key={i}>
            <span className={v.value === null ? 'null' : undefined} title={v.value === null ? 'NULL' : String(v.value)}>
              {v.value === null ? 'NULL' : typeof v.value === 'string' ? padded(v.value) : String(v.value)}
            </span>
            <span className="profile-bar" aria-hidden="true">
              <span style={{ width: `${rows ? (v.count / rows) * 100 : 0}%` }} />
            </span>
            <span className="num">
              {count(v.count)}행 ({percent(v.count, rows)})
            </span>
          </li>
        ))}
      </ul>
      {groups > values.length && (
        <p className="profile-more">
          그 밖의 값 {count(groups - values.length)}가지 · {count(rows - shown)}행
        </p>
      )}
      {text && (
        <ul className="profile-checks" aria-label={`${column} 값 검사`}>
          <li className={text.padded > 0 ? 'warn' : undefined}>앞뒤에 공백이 있는 값: {text.padded > 0 ? `${count(text.padded)}행` : '없음'}</li>
          <li className={text.caseGroups > 0 ? 'warn' : undefined}>
            대소문자만 다른 값:{' '}
            {text.caseGroups > 0
              ? `${count(text.caseGroups)}묶음${text.caseExample ? ` (예: ${text.caseExample.map(quoted).join(' · ')})` : ''}`
              : '없음'}
          </li>
        </ul>
      )}
    </>
  )
}

/** 테이블 프로필: DB가 전체 데이터로 정확히 센 컬럼별 통계. version이 바뀌면(데이터가 바뀌면) 다시 센다. */
export default function TableProfileView({ table, version, engine }: { table: string; version: number; engine?: string }) {
  const load = useLoad<TableProfile>(`${version}␟${table}`, () => profileTable(table))
  const [open, setOpen] = useState<{ key: string; columns: Set<string> }>({ key: '', columns: new Set() })
  const openKey = `${version}␟${table}`
  const opened = open.key === openKey ? open.columns : new Set<string>()
  const toggle = (name: string) => {
    const next = new Set(opened)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setOpen({ key: openKey, columns: next })
  }

  return (
    <section className="table-profile" aria-label={`${table} 프로필`}>
      {!load || load.status === 'loading' ? (
        <p className="profile-wait">DB가 전체 데이터를 세는 중…</p>
      ) : load.status === 'error' ? (
        <p className="profile-error">프로필을 만들지 못했습니다: {load.error}</p>
      ) : (
        <Body profile={load.data} engine={engine} opened={opened} toggle={toggle} version={version} />
      )}
    </section>
  )
}

function Body({
  profile,
  engine,
  opened,
  toggle,
  version,
}: {
  profile: TableProfile
  engine?: string
  opened: Set<string>
  toggle: (name: string) => void
  version: number
}) {
  const keys = profile.columns.filter((c) => c.key).map((c) => c.name)
  const refused = profile.columns.filter((c) => c.error)
  return (
    <>
      <div className="profile-summary">
        <strong>{profile.table}</strong>
        <span>
          {count(profile.rows)}행 · 컬럼 {profile.columns.length}개
        </span>
        <span className="muted">DB가 전체 데이터로 정확히 셌습니다 · {count(profile.elapsedMs)}ms</span>
      </div>
      <p className="profile-keys">
        {keys.length > 0 ? `키 후보: ${keys.join(', ')}` : '값이 모두 다르고 NULL이 없는 컬럼(키 후보)이 없습니다'}
      </p>
      {profile.committedOnly && <p className="profile-note">커밋하지 않은 변경은 빼고 셌습니다(DuckDB). 커밋하면 같아집니다</p>}
      <div className="profile-scroll">
      <table className="profile-table" aria-label={`${profile.table} 컬럼별 통계`}>
        <thead>
          <tr>
            <th scope="col">컬럼 · 타입</th>
            <th scope="col">NULL</th>
            <th scope="col">서로 다른 값</th>
            <th scope="col">최솟값</th>
            <th scope="col">최댓값</th>
            <th scope="col">평균</th>
          </tr>
        </thead>
        <tbody>
          {profile.columns.map((c) => {
            const expanded = opened.has(c.name)
            return (
              <Fragment key={c.name}>
                <tr aria-label={c.name} className={expanded ? 'open' : undefined}>
                  <td>
                    <button className="profile-col" aria-expanded={expanded} aria-label={c.name} onClick={() => toggle(c.name)}>
                      {c.name}
                    </button>
                    {c.key && <span className="profile-key">키 후보</span>}
                    <div className="profile-type">{c.type}</div>
                  </td>
                  <td className="num">
                    {c.nulls === null ? (
                      ''
                    ) : (
                      <>
                        <span
                          className="profile-bar null-bar"
                          role="meter"
                          aria-label={`${c.name} NULL 비율`}
                          aria-valuemin={0}
                          aria-valuemax={profile.rows}
                          aria-valuenow={c.nulls}
                        >
                          <span style={{ width: `${profile.rows ? (c.nulls / profile.rows) * 100 : 0}%` }} />
                        </span>
                        {count(c.nulls)} ({percent(c.nulls, profile.rows)})
                      </>
                    )}
                  </td>
                  <td className="num">{c.distinct === null ? '' : count(c.distinct)}</td>
                  <td title={show(c.min)}>
                    <span className="profile-cell">{show(c.min)}</span>
                  </td>
                  <td title={show(c.max)}>
                    <span className="profile-cell">{show(c.max)}</span>
                  </td>
                  <td className="num" title={show(c.avg)}>
                    <span className="profile-cell">{show(c.avg)}</span>
                  </td>
                </tr>
                {expanded && (
                  <tr className="profile-detail">
                    <td colSpan={6}>
                      <TopValues table={profile.table} column={c.name} version={version} />
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      </div>
      {refused.map((c) => (
        <p key={c.name} className="profile-note">
          {c.name}: {c.error}
        </p>
      ))}
      {engine === 'ORACLE' && <p className="profile-note">오라클은 빈 문자열('')을 NULL로 셉니다</p>}
    </>
  )
}
