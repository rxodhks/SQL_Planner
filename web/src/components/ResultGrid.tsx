import { useEffect, useRef, useState } from 'react'
import { queryCount, queryPage } from '../api'
import type { CellValue, Comparison, CompileError, Plan, QueryResult } from '../api'
import { failedToCompile } from '../script'
import CompareView from './CompareView'
import PlanView from './PlanView'
import './ResultGrid.css'

/** 문장 하나를 실행한 결과. sourceLine은 컴파일 오류 1번 줄이 입력창의 몇 번째 줄인지. */
export type StepOutcome =
  | { kind: 'done'; result: QueryResult; sourceLine?: number | null; sql?: string }
  | { kind: 'error'; message: string; output?: string[] | null }
  | { kind: 'note'; note: string }

export type Step = { line: number; text: string; outcome: StepOutcome }

export type ResultState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'error'; message: string; output?: string[] | null }
  /** sql: 이 결과를 낸 문장. 결과 비교에 쓴다 */
  | { kind: 'done'; result: QueryResult; sourceLine?: number | null; sql?: string }
  | { kind: 'note'; note: string }
  /** 여러 문장을 차례로 실행한 기록. total은 실행하려던 문장 수. */
  | { kind: 'script'; steps: Step[]; running: boolean; total: number }
  /** 두 조회 결과의 비교(DB가 전체 행으로) */
  | { kind: 'compare'; comparison: Comparison; baseTitle: string; otherTitle: string }
  /** 실행 계획(실행하지 않았다) */
  | { kind: 'plan'; plan: Plan; sql: string }

type Jump = (line: number, column: number) => void

const nf = new Intl.NumberFormat('ko-KR')

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}초`
}

function Cell({ value }: { value: CellValue }) {
  if (value === null) {
    return <td className="null">NULL</td>
  }
  return <td className={typeof value === 'number' ? 'num' : undefined}>{String(value)}</td>
}

function changed(result: QueryResult): string {
  const count = result.updateCount ?? 0
  return count > 0 ? `${nf.format(count)}행이 변경되었습니다` : '실행되었습니다'
}

/** 한 페이지에 보여 주는 최대 행 수(서버와 같다) */
export const PAGE_SIZE = 1000

type PageView = { page: number; rows: CellValue[][]; hasMore: boolean }

function Grid({ result, paged = true }: { result: QueryResult; paged?: boolean }) {
  const pageId = paged && result.truncated ? (result.pageId ?? null) : null
  const [view, setView] = useState<PageView>({ page: 0, rows: result.rows, hasMore: result.truncated })
  const [cache, setCache] = useState<Map<number, PageView>>(() => new Map())
  const [total, setTotal] = useState<number | null | 'unknown'>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [typed, setTyped] = useState('1')
  const scroller = useRef<HTMLDivElement>(null)

  // 페이지가 바뀌면 표를 맨 위부터
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [view.page])

  // 새 결과가 오면 첫 페이지부터
  useEffect(() => {
    const first = { page: 0, rows: result.rows, hasMore: result.truncated }
    setView(first)
    setCache(new Map([[0, first]]))
    setTotal(null)
    setError(null)
    setTyped('1')
    if (!pageId) return
    let alive = true
    queryCount(pageId).then(
      (r) => alive && setTotal(r.total),
      () => alive && setTotal('unknown'),
    )
    return () => {
      alive = false
    }
  }, [result, pageId])

  const pages = typeof total === 'number' ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : null
  const lastIndex = pages !== null ? pages - 1 : null
  const canNext = lastIndex !== null ? view.page < lastIndex : view.hasMore

  const go = (target: number) => {
    if (!pageId || loading) return
    const page = Math.max(0, lastIndex !== null ? Math.min(target, lastIndex) : target)
    setTyped(String(page + 1))
    if (page === view.page) return
    const hit = cache.get(page)
    if (hit) {
      setView(hit)
      setError(null)
      return
    }
    setLoading(true)
    queryPage(pageId, page).then(
      (r) => {
        // 전체 행 수를 모를 때 끝을 지나쳐 빈 페이지가 오면 지금 페이지에 머문다.
        if (r.rows.length === 0 && r.page > 0) {
          setError(`${nf.format(r.page + 1)}페이지는 없습니다. 결과가 그 앞에서 끝납니다`)
          setTyped(String(view.page + 1))
          setLoading(false)
          return
        }
        const next = { page: r.page, rows: r.rows, hasMore: r.hasMore }
        setCache((m) => new Map(m).set(r.page, next))
        setView(next)
        setTyped(String(r.page + 1))
        setError(null)
        setLoading(false)
      },
      (e: unknown) => {
        setError(e instanceof Error ? e.message : String(e))
        setTyped(String(view.page + 1))
        setLoading(false)
      },
    )
  }

  // [이름, 기호, 갈 페이지(0부터)]. 남은 페이지가 모자라면 go가 처음·끝 페이지로 맞춘다.
  const back: [string, string, number][] = [
    ['첫 페이지', '⇤', 0],
    ['100페이지 앞', '⋘', view.page - 100],
    ['10페이지 앞', '«', view.page - 10],
    ['이전 페이지', '‹', view.page - 1],
  ]
  // 마지막 페이지는 전체 행 수를 알아야 갈 수 있다.
  const forward: [string, string, number | null][] = [
    ['다음 페이지', '›', view.page + 1],
    ['10페이지 뒤', '»', view.page + 10],
    ['100페이지 뒤', '⋙', view.page + 100],
    ['마지막 페이지', '⇥', lastIndex],
  ]

  const offset = view.page * PAGE_SIZE
  const count = pageId
    ? typeof total === 'number'
      ? `전체 ${nf.format(total)}행`
      : `${nf.format(PAGE_SIZE)}행 이상`
    : `${nf.format(result.rows.length)}행`
  return (
    <>
      <div className="result-summary">
        <span>
          {count} · {seconds(result.elapsedMs)}
        </span>
        {result.truncated && !pageId && <span className="result-note">처음 1,000행만 표시합니다</span>}
      </div>
      <div className="result-scroll" ref={scroller}>
        <table className="grid">
          <thead>
            <tr>
              <th scope="col" className="rownum">
                #
              </th>
              {result.columns.map((c, i) => (
                <th scope="col" key={i}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.rows.map((row, r) => (
              <tr key={offset + r}>
                <td className="rownum">{offset + r + 1}</td>
                {row.map((v, i) => (
                  <Cell key={i} value={v} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {view.rows.length === 0 && <p className="result-message">결과가 없습니다</p>}
      </div>
      {pageId && (
        <nav className="result-pager" aria-label="결과 페이지" aria-busy={loading}>
          {back.map(([label, symbol, target]) => (
            <button key={label} type="button" aria-label={label} title={label} disabled={view.page === 0 || loading} onClick={() => go(target)}>
              {symbol}
            </button>
          ))}
          <input
            type="number"
            aria-label="페이지 번호"
            min={1}
            max={pages ?? undefined}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                const n = Number(typed)
                if (Number.isFinite(n) && n >= 1) go(Math.floor(n) - 1)
                else setTyped(String(view.page + 1))
              }
            }}
            onBlur={() => setTyped(String(view.page + 1))}
          />
          <span className="pages">/ {pages ?? (total === 'unknown' ? '?' : '…')}</span>
          {forward.map(([label, symbol, target]) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              title={label}
              disabled={!canNext || loading || target === null}
              onClick={() => target !== null && go(target)}
            >
              {symbol}
            </button>
          ))}
          {error && (
            <span role="alert" className="pager-error">
              {error}
            </span>
          )}
        </nav>
      )}
    </>
  )
}

function Output({ lines }: { lines: string[] | null | undefined }) {
  if (!lines || lines.length === 0) return null
  return (
    <section className="result-output" aria-label="DBMS_OUTPUT 출력">
      <h3>출력</h3>
      <pre>{lines.join('\n')}</pre>
    </section>
  )
}

function CompileErrors({ errors, sourceLine, onJump }: { errors: CompileError[]; sourceLine?: number | null; onJump?: Jump }) {
  if (errors.length === 0) return <p className="result-message">컴파일되었습니다</p>
  const failed = errors.filter((e) => e.attribute !== 'WARNING').length
  const line = (e: CompileError) => (sourceLine ? sourceLine + e.line - 1 : e.line)
  return (
    <div className="compile-errors">
      <p role="alert" className="result-error">
        {failed > 0
          ? `컴파일 오류 ${failed}개: 프로그램은 만들어졌지만 쓸 수 없는 상태입니다`
          : `컴파일 경고 ${errors.length}개`}
      </p>
      <ul>
        {errors.map((e, i) => (
          <li key={i}>
            <button type="button" className={e.attribute === 'WARNING' ? 'warning' : undefined} onClick={() => onJump?.(line(e), e.position)}>
              <span className="where">
                {line(e)}줄 {e.position}칸
              </span>
              {e.text}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 문장 하나의 결과(그리드 또는 메시지)와 컴파일 오류 */
function Single({ result, sourceLine, onJump }: { result: QueryResult; sourceLine?: number | null; onJump?: Jump }) {
  return (
    <div className="result">
      {result.columns.length === 0 ? (
        <p className="result-message">
          {changed(result)}
          <span className="result-time"> · {seconds(result.elapsedMs)}</span>
        </p>
      ) : (
        <Grid result={result} />
      )}
      {result.compileErrors && <CompileErrors errors={result.compileErrors} sourceLine={sourceLine} onJump={onJump} />}
      <Output lines={result.output} />
    </div>
  )
}

function firstLine(text: string) {
  const line = text.split('\n')[0]
  return line.length > 60 ? `${line.slice(0, 60)}…` : line
}

function StepItem({ step, onJump }: { step: Step; onJump?: Jump }) {
  const o = step.outcome
  const failed = o.kind === 'error' || (o.kind === 'done' && failedToCompile(o.result))
  return (
    <li className={failed ? 'step failed' : o.kind === 'note' ? 'step note' : 'step'}>
      <span className="step-mark" aria-hidden="true">
        {failed ? '✕' : o.kind === 'note' ? '·' : '✓'}
      </span>
      <span className="step-line">{step.line}줄</span>
      <code title={step.text}>{firstLine(step.text)}</code>
      <span className="step-outcome">
        {o.kind === 'error'
          ? o.message
          : o.kind === 'note'
            ? o.note
            : o.result.columns.length > 0
              ? `${nf.format(o.result.rows.length)}행`
              : o.result.compileErrors
                ? o.result.compileErrors.length === 0
                  ? '컴파일되었습니다'
                  : ''
                : changed(o.result)}
      </span>
      {o.kind === 'done' && o.result.compileErrors && o.result.compileErrors.length > 0 && (
        <CompileErrors errors={o.result.compileErrors} sourceLine={o.sourceLine} onJump={onJump} />
      )}
    </li>
  )
}

function Script({ steps, running, total, onJump }: { steps: Step[]; running: boolean; total: number; onJump?: Jump }) {
  const last = steps[steps.length - 1]
  const stopped =
    !!last && (last.outcome.kind === 'error' || (last.outcome.kind === 'done' && failedToCompile(last.outcome.result)))
  const summary = running
    ? `${total}개 중 ${steps.length + 1}번째 실행 중…`
    : stopped
      ? `${total}개 중 ${steps.length}번째 문장에서 오류로 멈췄습니다`
      : `${total}개 문장을 모두 실행했습니다`
  const output = steps.flatMap((s) =>
    s.outcome.kind === 'done' ? (s.outcome.result.output ?? []) : s.outcome.kind === 'error' ? (s.outcome.output ?? []) : [],
  )
  const lastQuery = [...steps]
    .reverse()
    .find((s): s is Step & { outcome: { kind: 'done'; result: QueryResult } } => s.outcome.kind === 'done' && s.outcome.result.columns.length > 0)
  return (
    <div className="result script">
      <p className={stopped ? 'result-error' : 'result-message'}>{summary}</p>
      <ol className="script-log" aria-label="스크립트 실행 기록">
        {steps.map((s, i) => (
          <StepItem key={i} step={s} onJump={onJump} />
        ))}
      </ol>
      <Output lines={output} />
      {lastQuery && (
        <>
          <p className="result-message script-grid-title">{lastQuery.line}줄 결과</p>
          <Grid result={lastQuery.outcome.result} paged={false} />
        </>
      )}
    </div>
  )
}

export default function ResultGrid({ state, onJump }: { state: ResultState; onJump?: Jump }) {
  if (state.kind === 'idle') {
    return <p className="result-message">쿼리를 실행하면 결과가 여기에 표시됩니다</p>
  }
  if (state.kind === 'running') {
    return <p className="result-message">실행 중…</p>
  }
  if (state.kind === 'note') {
    return <p className="result-message">{state.note}</p>
  }
  if (state.kind === 'plan') {
    return <PlanView plan={state.plan} sql={state.sql} />
  }
  if (state.kind === 'compare') {
    return <CompareView comparison={state.comparison} baseTitle={state.baseTitle} otherTitle={state.otherTitle} />
  }
  if (state.kind === 'error') {
    return (
      <div className="result">
        <p role="alert" className="result-error">
          {state.message}
        </p>
        <Output lines={state.output} />
      </div>
    )
  }
  if (state.kind === 'script') {
    return <Script steps={state.steps} running={state.running} total={state.total} onJump={onJump} />
  }
  return <Single result={state.result} sourceLine={state.sourceLine} onJump={onJump} />
}
