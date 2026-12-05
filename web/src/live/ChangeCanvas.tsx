import { AnimatePresence, MotionConfig, motion, type Transition } from 'motion/react'
import { createContext, useContext, useState } from 'react'
import { rehearse, type Rehearsal } from '../api'
import type { CellValue, Diagnosis, GroupSample, JoinSample, LimitSample, SetOpSample, SubquerySample, TableInfo, TableSample, WindowSample } from '../api'
import { whereExample } from '../sqlBuilders'
import type { InsertMultiShape, MergeShape } from './change'
import type { DdlConstraint, DdlShape } from './ddl'
import { joinReady, subqueryKey, type DmlShape, type JoinKind, type JoinShape, type LimitShape, type OutputShape, type Picked, type PivotShape, type QueryShape, type Slot, type SubqueryUse } from './queryShape'
import { distinctOrderInSelect, type Load, type Samples } from './useSamples'
import RowTraceView from './RowTraceView'
import type { RowTrace } from './useRowTrace'
import { EmptyDiagnosis } from './EmptyDiagnosis'
import './ChangeCanvas.css'

/** 행 수 등 큰 숫자를 1,234처럼 쉼표로 끊는다. */
const fmt = (n: number) => n.toLocaleString('ko-KR')

/** 최종 결과 표에서 처음 보여 주는 행 수와 펼쳤을 때의 행 수(서버 최대) */
export const RESULT_ROWS = 6
export const MORE_RESULT_ROWS = 50

/** 최종 결과를 펼쳤는지(rows)와 바꾸는 함수. 여러 본문 함수에 넘기지 않으려고 컨텍스트로 둔다. */
const ResultRows = createContext<{ rows: number | null; set?: (rows: number | null) => void }>({ rows: null })

/** 최종 결과 표에서 눌린 행(행 추적). select가 있을 때만 행을 누를 수 있다. */
const RowPick = createContext<{ selected: number | null; select?: (index: number | null) => void }>({ selected: null })

/** 최종 결과 표 제목 옆: 전체 행 수, 보이는 행 수, 더 보기·접기 버튼 */
function ResultCaption({ total, shown, prefix = '' }: { total: number; shown: number; prefix?: string }) {
  const { rows, set } = useContext(ResultRows)
  const more = rows === null && shown < total && total > RESULT_ROWS
  return (
    <>
      <span className="alias">
        {/* 구간으로 계산하면 행 수가 그 구간 기준이라 '전체'라 하지 않는다 */}
        {prefix || '전체 '}{fmt(total)}행{shown < total ? ` 중 앞의 ${fmt(shown)}행` : ''}
      </span>
      {set && more && (
        <button type="button" className="more-rows" onClick={() => set(MORE_RESULT_ROWS)}>
          {fmt(MORE_RESULT_ROWS)}행까지 보기
        </button>
      )}
      {set && rows !== null && (
        <button type="button" className="more-rows" onClick={() => set(null)}>
          {RESULT_ROWS}행만 보기
        </button>
      )}
    </>
  )
}

/** 행 높이를 고정해 연결선 좌표를 계산으로 정한다. CSS와 같은 값. */
const NAME_H = 26
const ROW_H = 26
const LINK_W = 56

/**
 * delete·change·insert: 데이터 변경 미리보기(빨강·노랑·초록).
 * cut·skip·gap: 행 개수 제한에서 잘리는 행, OFFSET으로 건너뛰는 행, 사이에 생략한 행.
 */
type Tone = 'plain' | 'match' | 'lonely' | 'dim' | 'null' | 'delete' | 'change' | 'insert' | 'cut' | 'skip' | 'gap' | 'subtotal' | 'total' | 'duplicate'
/** group: GROUP BY에서 속한 그룹 번호(색), dropped: HAVING에서 빠지는 그룹, cellClass: 칸마다 덧붙일 클래스 */
type RowView = { key: string; cells: CellValue[]; tone: Tone; group?: number; dropped?: boolean; cellClass?: (string | undefined)[] }
type TableView = {
  name: string
  alias: string | null
  columns: string[]
  rows: RowView[]
  /** 짝을 이루는 컬럼 위치(강조용) */
  keyColumn: number
  /** SELECT에서 고른 컬럼이면 true. null이면 고르지 않음(모두 보통). */
  pick?: boolean[] | null
  /** SELECT 식으로 새로 생긴(계산한) 컬럼이면 true */
  fresh?: boolean[] | null
  busy: boolean
  error: string | null
}
/** dropped: WHERE에 맞지 않아 결과에서 빠진 짝 */
type Link = { from: number; to: number; kind: 'match' | 'null'; dropped?: boolean }

/**
 * 쫀득한 스프링: 목표를 살짝 지나쳤다 돌아온다(감쇠비 약 0.55).
 * 행이 많은 테이블은 질량을 키워 더 묵직하게 움직인다.
 */
const spring = (rows = 0): Transition => ({ type: 'spring', stiffness: 420, damping: 22, mass: 1 + Math.min(rows, 8) * 0.12 })

const show = (v: CellValue) => (v === null ? 'NULL' : String(v))
const nulls = (n: number): CellValue[] => Array.from({ length: n }, () => null)

/** 같은 값의 행이 여러 번 나와도 키가 겹치지 않게 순번을 붙인다. */
function keyed(rows: Omit<RowView, 'key'>[], prefix: string): RowView[] {
  const seen = new Map<string, number>()
  return rows.map((r) => {
    const base = `${prefix}${JSON.stringify(r.cells)}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return { ...r, key: `${base}#${n}` }
  })
}

const sampleRows = (load: Load<TableSample>): RowView[] =>
  load.status === 'ready' ? keyed(load.data.rows.map((cells) => ({ cells, tone: 'plain' as Tone })), 'r') : []

/** 컬럼마다 고른 것인지. 고르지 않았으면 null('all'은 모두 고름). */
function pickFlags(columns: string[], side: 'all' | string[] | null): boolean[] | null {
  if (side === null) return null
  return columns.map((c) => side === 'all' || side.includes(c))
}

function tableView(
  slot: Extract<Slot, { kind: 'table' }>,
  load: Load<TableSample>,
  keyName: string | null,
  side: 'all' | string[] | null = null,
): TableView {
  const columns = load.status === 'ready' ? load.data.columns : slot.table.columns.map((c) => c.name)
  return {
    pick: pickFlags(columns, side),
    name: slot.table.name,
    alias: slot.alias,
    columns,
    rows: sampleRows(load),
    keyColumn: keyName ? columns.indexOf(keyName) : -1,
    busy: load.status === 'loading',
    error: load.status === 'error' ? load.error : null,
  }
}

type JoinView = {
  left: TableView
  right: TableView
  links: Link[]
  combined: { columns: string[]; rows: RowView[] }
  /** WHERE 판정 전 합쳐진 행 수와 그중 남은 수 */
  total: number
  kept: number
  order: 'none' | 'sorted' | 'unknown'
}

/**
 * DB가 고른 짝(matched)과 짝 없는 행으로 양쪽 테이블, 연결선, 합쳐진 테이블을 만든다.
 * 조인 종류는 짝 없는 행을 남길지만 정하므로, 종류를 바꾸면 다시 묻지 않고 바로 반영한다.
 */
function joinView(kind: JoinKind, data: JoinSample, base: TableView, right: TableView): JoinView {
  const keepLeft = kind === 'LEFT' || kind === 'FULL'
  const keepRight = kind === 'RIGHT' || kind === 'FULL'
  const leftRows: { cells: CellValue[]; tone: Tone }[] = []
  const rightRows: { cells: CellValue[]; tone: Tone }[] = []
  const leftIndex = new Map<string, number>()
  const rightIndex = new Map<string, number>()
  const links: Link[] = []
  const combined: { cells: CellValue[]; tone: Tone; keep: boolean; rank: number | null | undefined }[] = []

  for (const pair of data.matched) {
    const keep = pair.keep !== false
    const lk = JSON.stringify(pair.left)
    const rk = JSON.stringify(pair.right)
    if (!leftIndex.has(lk)) {
      leftIndex.set(lk, leftRows.length)
      leftRows.push({ cells: pair.left, tone: 'match' })
    }
    if (!rightIndex.has(rk)) {
      rightIndex.set(rk, rightRows.length)
      rightRows.push({ cells: pair.right, tone: 'match' })
    }
    links.push({ from: leftIndex.get(lk)!, to: rightIndex.get(rk)!, kind: 'match', dropped: !keep })
    combined.push({ cells: [...pair.left, ...pair.right], tone: 'plain', keep, rank: pair.rank })
  }
  const lonelyLeft = data.leftOnly.map((cells) => {
    leftRows.push({ cells, tone: keepLeft ? 'lonely' : 'dim' })
    return leftRows.length - 1
  })
  const lonelyRight = data.rightOnly.map((cells) => {
    rightRows.push({ cells, tone: keepRight ? 'lonely' : 'dim' })
    return rightRows.length - 1
  })
  if (keepLeft && lonelyLeft.length > 0) {
    const nullRow = rightRows.length
    rightRows.push({ cells: nulls(data.right.columns.length), tone: 'null' })
    lonelyLeft.forEach((i, n) => {
      const keep = data.leftOnlyKeep?.[n] !== false
      links.push({ from: i, to: nullRow, kind: 'null', dropped: !keep })
      combined.push({ cells: [...leftRows[i].cells, ...nulls(data.right.columns.length)], tone: 'lonely', keep, rank: data.leftOnlyRank?.[n] })
    })
  }
  if (keepRight && lonelyRight.length > 0) {
    const nullRow = leftRows.length
    leftRows.push({ cells: nulls(data.left.columns.length), tone: 'null' })
    lonelyRight.forEach((j, n) => {
      const keep = data.rightOnlyKeep?.[n] !== false
      links.push({ from: nullRow, to: j, kind: 'null', dropped: !keep })
      combined.push({ cells: [...nulls(data.left.columns.length), ...rightRows[j].cells], tone: 'lonely', keep, rank: data.rightOnlyRank?.[n] })
    })
  }
  const kept = combined.filter((r) => r.keep)
  const sorted = byRank(kept)
  return {
    left: { ...base, columns: data.left.columns, rows: keyed(leftRows, 'r'), busy: false, error: null },
    right: { ...right, columns: data.right.columns, rows: keyed(rightRows, 'r'), busy: false, error: null },
    links,
    combined: {
      columns: [...data.left.columns, ...data.right.columns],
      rows: keyed(sorted.rows, 'c'),
    },
    total: combined.length,
    kept: kept.length,
    order: sorted.order,
  }
}

/**
 * DB가 준 순위대로 세운다(같은 순위는 원래 순서). 순위가 하나도 없으면 그대로(none),
 * 모르는 행이 있으면 옮기지 않는다(unknown).
 */
function byRank<T extends { rank?: number | null }>(rows: T[]): { rows: T[]; order: 'none' | 'sorted' | 'unknown' } {
  if (rows.every((r) => r.rank === undefined)) return { rows, order: 'none' }
  if (rows.some((r) => r.rank === null || r.rank === undefined)) return { rows, order: 'unknown' }
  return {
    rows: rows
      .map((r, i) => ({ r, i }))
      .sort((a, b) => a.r.rank! - b.r.rank! || a.i - b.i)
      .map((x) => x.r),
    order: 'sorted',
  }
}

/**
 * 계산 컬럼: 조인의 행마다 DB가 계산한 SELECT 값. 조인 종류에 맞게 짝 없는 행을 남기고,
 * WHERE에서 빠진 행은 빼고, ORDER BY 순위가 있으면 그 순서로 놓는다(합쳐진 테이블과 같은 규칙).
 */
function projectedJoinRows(kind: JoinKind, data: JoinSample): CellValue[][] {
  const keepLeft = kind === 'LEFT' || kind === 'FULL'
  const keepRight = kind === 'RIGHT' || kind === 'FULL'
  const rows: { values: CellValue[]; keep: boolean; rank: number | null | undefined }[] = []
  for (const pair of data.matched) rows.push({ values: pair.values ?? [], keep: pair.keep !== false, rank: pair.rank })
  if (keepLeft) {
    data.leftOnly.forEach((_, n) =>
      rows.push({ values: data.leftOnlyValues?.[n] ?? [], keep: data.leftOnlyKeep?.[n] !== false, rank: data.leftOnlyRank?.[n] }),
    )
  }
  if (keepRight) {
    data.rightOnly.forEach((_, n) =>
      rows.push({ values: data.rightOnlyValues?.[n] ?? [], keep: data.rightOnlyKeep?.[n] !== false, rank: data.rightOnlyRank?.[n] }),
    )
  }
  return byRank(rows.filter((r) => r.keep)).rows.map((r) => r.values)
}

/** 계산 컬럼: 기준 테이블의 대표 행마다 DB가 계산한 SELECT 값(WHERE를 통과한 행만, 순위대로). */
function projectedTableRows(data: TableSample): CellValue[][] {
  const rows = data.rows
    .map((_, i) => ({ values: data.values?.[i] ?? [], keep: data.keep?.[i] !== false, rank: data.rank ? data.rank[i] : undefined }))
    .filter((r) => r.keep)
  return byRank(rows).rows.map((r) => r.values)
}

/** 행 개수 제한: 결과 순서 번호와 함께, 위치가 건너뛰는 곳에는 ⋯ 행을 넣는다. */
function limitRows(data: LimitSample, width: number): Omit<RowView, 'key'>[] {
  const out: Omit<RowView, 'key'>[] = []
  const tone = { kept: 'plain', cut: 'cut', skipped: 'skip' } as const
  data.rows.forEach((r, i) => {
    if (i > 0 && r.pos !== data.rows[i - 1].pos + 1) out.push({ cells: Array<CellValue>(width + 1).fill('⋯'), tone: 'gap' })
    out.push({ cells: [r.pos + 1, ...r.values], tone: tone[r.state] })
  })
  return out
}

/** PIVOT·UNPIVOT 설명. 펼치기 전은 위의 테이블, 펼친 뒤는 최종 결과 표다. */
function pivotText(p: PivotShape): string {
  if (p.kind === 'PIVOT') {
    return `PIVOT: ${p.column} 값(${p.values})마다 컬럼을 하나씩 만들고 ${p.aggregate}로 채웁니다. 위 표가 펼치기 전, 최종 결과가 펼친 뒤입니다`
  }
  return `UNPIVOT: 컬럼 ${p.values}를 행으로 세워, 컬럼 이름은 ${p.column}에, 값은 ${p.aggregate}에 담습니다. 위 표가 세우기 전, 최종 결과가 세운 뒤입니다`
}

function limitText(limit: LimitShape, data: LimitSample): string {
  const s = limit.syntax
  if (limit.percent) {
    const skip = data.offset > 0 ? `앞의 ${fmt(data.offset)}행을 건너뛰고 ` : ''
    return `FETCH ${limit.count} PERCENT: 전체 ${fmt(data.total)}행의 ${limit.count}%를 올림한 ${skip}${fmt(data.resultCount)}행만 남고 나머지는 잘립니다`
  }
  if (limit.ties) {
    return `FETCH … WITH TIES: 앞의 ${limit.count}행에 더해 마지막 행과 ORDER BY 값이 같은 행까지 ${fmt(data.resultCount)}행이 남습니다`
  }
  if (s === 'ROWNUM') return `ROWNUM: WHERE를 통과한 행에 읽은 순서대로 번호를 붙여 ${fmt(data.resultCount)}행만 남깁니다`
  if (data.offset > 0) {
    return limit.count === null
      ? `${s}: 전체 ${fmt(data.total)}행 중 앞의 ${fmt(data.offset)}행을 건너뛰고 나머지 ${fmt(data.resultCount)}행이 남습니다`
      : `${s}: 전체 ${fmt(data.total)}행 중 앞의 ${fmt(data.offset)}행을 건너뛰고 다음 ${fmt(data.resultCount)}행만 남습니다`
  }
  if (data.resultCount >= data.total) return `${s}: 전체 ${fmt(data.total)}행이 제한보다 적어 모두 남습니다`
  return `${s}: 전체 ${fmt(data.total)}행 중 앞의 ${fmt(data.resultCount)}행만 남고 나머지는 잘립니다`
}

/** 행이 많은 표(데이터를 나눠 계산하는 구간)는 스크롤 안에서 보이는 행만 그린다. */
const VIRTUAL_FROM = 60
const ROW_HEIGHT = 25
const SCROLL_HEIGHT = 360
const OVERSCAN = 20

function Table({
  view,
  label,
  title,
  placeholderRows = 3,
  awaiting = false,
  scrollTall = false,
}: {
  view: Omit<TableView, 'name' | 'alias'>
  label: string
  title: React.ReactNode
  placeholderRows?: number
  /** 최종 결과 표: 펼쳐서 행이 많으면 정해 둔 높이 안에서 스크롤 */
  scrollTall?: boolean
  /** WHERE 판정을 기다리는 표: 행이 걸러질 준비로 살짝 출렁인다 */
  awaiting?: boolean
}) {
  const [scrollTop, setScrollTop] = useState(0)
  const rowPick = useContext(RowPick)
  // 최종 결과 표의 행은 눌러서 어디서 왔는지 볼 수 있다
  const pickable = scrollTall && !!rowPick.select
  const pickProps = (index: number) =>
    pickable
      ? {
          'aria-selected': rowPick.selected === index,
          tabIndex: 0,
          onClick: () => rowPick.select?.(rowPick.selected === index ? null : index),
          onKeyDown: (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              rowPick.select?.(rowPick.selected === index ? null : index)
            }
          },
        }
      : {}
  const pickedClass = (index: number) => (pickable && rowPick.selected === index ? 'picked' : '')
  if (view.rows.length > VIRTUAL_FROM) {
    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
    const last = Math.min(view.rows.length, Math.ceil((scrollTop + SCROLL_HEIGHT) / ROW_HEIGHT) + OVERSCAN)
    const cell = (r: RowView) =>
      r.cells.map((v, i) => (
        <td key={i} className={[v === null ? 'null' : '', i === view.keyColumn ? 'key' : '', pickClass(view.pick, i) ?? '', view.fresh?.[i] ? 'col-new' : '', r.cellClass?.[i] ?? ''].join(' ').trim() || undefined} title={show(v)}>
          {show(v)}
        </td>
      ))
    return (
      <motion.div className="live-table live-table-virtual" data-final-result={scrollTall || undefined} layout initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
        <div className="live-table-name">{title}</div>
        <div className="live-scroll" style={{ maxHeight: SCROLL_HEIGHT }} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
          <table aria-label={label} aria-busy={view.busy} aria-rowcount={view.rows.length + 1}>
            <thead>
              <tr>
                {view.columns.map((c, i) => (
                  <th key={`${c}-${i}`} scope="col" title={c} className={[pickClass(view.pick, i), view.fresh?.[i] ? 'col-new' : ''].join(' ').trim() || undefined}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {first > 0 && <tr aria-hidden="true" style={{ height: first * ROW_HEIGHT }} />}
              {view.rows.slice(first, last).map((r, j) => (
                <tr key={r.key} className={[`tone-${r.tone}`, r.group !== undefined ? `grp-${r.group % 4}` : '', r.dropped ? 'dropped' : '', pickedClass(first + j)].join(' ').trim()} {...pickProps(first + j)}>
                  {cell(r)}
                </tr>
              ))}
              {last < view.rows.length && <tr aria-hidden="true" style={{ height: (view.rows.length - last) * ROW_HEIGHT }} />}
            </tbody>
          </table>
        </div>
        {view.error && <p className="live-error">대표 행을 가져오지 못했습니다: {view.error}</p>}
      </motion.div>
    )
  }
  const skeleton = view.busy && view.rows.length === 0
  return (
    <motion.div
      className={awaiting ? 'live-table awaiting' : 'live-table'}
      data-final-result={scrollTall || undefined}
      layout
      initial={{ opacity: 0, x: -28, scale: 0.92 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={spring(view.rows.length)}
    >
      <div className="live-table-name">{title}</div>
      {/* 펼친 최종 결과처럼 행이 많으면 정해 둔 높이 안에서 스크롤한다 */}
      <ScrollWhen tall={scrollTall && view.rows.length > SCROLL_FROM}>
      <table aria-label={label} aria-busy={view.busy}>
        <thead>
          <tr>
            {view.columns.map((c, i) => (
              <th key={`${c}-${i}`} scope="col" title={c} className={[pickClass(view.pick, i), view.fresh?.[i] ? 'col-new' : ''].join(' ').trim() || undefined}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <AnimatePresence initial={false}>
            {view.rows.map((r, ri) => (
              <motion.tr
                key={r.key}
                layout="position"
                className={[`tone-${r.tone}`, r.group !== undefined ? `grp-${r.group % 4}` : '', r.dropped ? 'dropped' : '', pickedClass(ri)].join(' ').trim()}
                {...pickProps(ri)}
                initial={r.tone === 'null' ? { opacity: 0, scaleY: 0.3 } : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0, scaleY: 1 }}
                exit={{ opacity: 0, x: 16, transition: { duration: 0.12 } }}
                transition={spring(view.rows.length)}
              >
                {r.cells.map((v, i) => (
                  <td
                    key={i}
                    className={
                      [v === null ? 'null' : '', i === view.keyColumn ? 'key' : '', pickClass(view.pick, i) ?? '', view.fresh?.[i] ? 'col-new' : '', r.cellClass?.[i] ?? '']
                        .join(' ')
                        .trim() || undefined
                    }
                    title={show(v)}
                  >
                    {show(v)}
                  </td>
                ))}
              </motion.tr>
            ))}
          </AnimatePresence>
          {skeleton &&
            Array.from({ length: placeholderRows }, (_, i) => (
              <tr key={`s${i}`} className="skeleton" aria-hidden="true">
                {view.columns.map((c, j) => (
                  <td key={`${c}-${j}`}>
                    <span />
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
      </ScrollWhen>
      {view.error && <p className="live-error">대표 행을 가져오지 못했습니다: {view.error}</p>}
    </motion.div>
  )
}

/** 이 행 수를 넘으면 표를 SCROLL_HEIGHT 안에서 스크롤한다(펼친 최종 결과 50행 등). */
const SCROLL_FROM = 13

function ScrollWhen({ tall, children }: { tall: boolean; children: React.ReactNode }) {
  return tall ? (
    <div className="live-scroll" style={{ maxHeight: SCROLL_HEIGHT }}>
      {children}
    </div>
  ) : (
    <>{children}</>
  )
}

/** 데이터를 나눠 계산하는 구간을 넘기는 버튼(첫 테이블 이름 옆) */
function ChunkPager({ name, chunk, onChunk }: { name: string; chunk: { index: number; size: number; total: number | null }; onChunk?: (index: number) => void }) {
  const pages = chunk.total === null ? null : Math.max(1, Math.ceil(chunk.total / chunk.size))
  const last = pages === null ? null : pages - 1
  return (
    <nav className="chunk-pager" aria-label={`${name} 구간`}>
      <button type="button" aria-label="이전 구간" disabled={chunk.index === 0 || !onChunk} onClick={() => onChunk?.(chunk.index - 1)}>
        ‹
      </button>
      <span>
        {chunk.index + 1} / {pages ?? '?'}
      </span>
      <button type="button" aria-label="다음 구간" disabled={!onChunk || (last !== null && chunk.index >= last)} onClick={() => onChunk?.(chunk.index + 1)}>
        ›
      </button>
    </nav>
  )
}

/** ORDER BY를 DB에 보낼 수 있는 상태인지(useSamples와 같은 판단) */
const sentOrderReady = (o: NonNullable<Extract<QueryShape, { state: 'select' }>['order']>) =>
  o.complete && !o.blocked && !o.issue && !o.unresolved && o.items.length > 0

const pickClass = (pick: boolean[] | null | undefined, i: number) => (pick ? (pick[i] ? 'col-picked' : 'col-dim') : undefined)

function SlotBox({ title, text }: { title: string; text?: string }) {
  return (
    <motion.div
      className="live-slot"
      layout
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.85 }}
      transition={spring()}
    >
      <span>{title}</span>
      {text && <code>{text}</code>}
    </motion.div>
  )
}

function Links({ links, rows }: { links: Link[]; rows: number }) {
  const height = NAME_H + ROW_H + rows * ROW_H
  const y = (i: number) => NAME_H + ROW_H + i * ROW_H + ROW_H / 2
  const matches = links.filter((l) => l.kind === 'match').length
  const lonely = links.length - matches
  const label = lonely > 0 ? `짝 ${matches}개는 실선, 짝 없는 ${lonely}개는 NULL 행으로 점선` : `짝 ${matches}개는 실선`
  return (
    <svg className="live-links" role="img" aria-label={label} width={LINK_W} height={height} viewBox={`0 0 ${LINK_W} ${height}`}>
      {links.map((l) => {
        const y1 = y(l.from)
        const y2 = y(l.to)
        const mid = LINK_W / 2
        return (
          <motion.path
            key={`${l.kind}-${l.from}-${l.to}`}
            data-link={l.kind}
            data-dropped={l.dropped ? 'true' : undefined}
            d={`M2 ${y1} C${mid} ${y1} ${mid} ${y2} ${LINK_W - 2} ${y2}`}
            className={`${l.kind === 'match' ? 'link-match' : 'link-null'}${l.dropped ? ' link-dropped' : ''}`}
            // 실선은 그려 나가고, 점선은 왼쪽에서 고무줄처럼 늘어난다.
            // pathLength 애니메이션은 경로 길이를 1로 바꿔 점선 간격(3 5)을 없애므로 점선에는 쓰지 않는다.
            style={l.kind === 'null' ? { originX: 0, transformBox: 'fill-box' } : undefined}
            initial={l.kind === 'match' ? { pathLength: 0, opacity: 0 } : { scaleX: 0, opacity: 0 }}
            // 투명도는 Motion이 인라인으로 정하므로, 빠진 짝을 흐리게 하는 것도 여기서 한다(CSS opacity는 덮인다).
            animate={l.kind === 'match' ? { pathLength: 1, opacity: l.dropped ? 0.22 : 1 } : { scaleX: 1, opacity: l.dropped ? 0.22 : 1 }}
            transition={{ ...spring(), delay: 0.04 * l.from }}
          />
        )
      })}
    </svg>
  )
}

const title = (name: string, alias: string | null) => (
  <>
    {name}
    {alias && <span className="alias">{alias}</span>}
  </>
)

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="live-hint">{children}</p>
}

type Props = {
  shape: QueryShape
  samples: Samples
  connected: boolean
  /** 연결 직후 테이블 목록을 아직 받지 못했으면 이름을 판단하지 않는다. */
  tablesLoading?: boolean
  /** ON 조건을 기다릴 때 보여 줄 예(찾아 둔 관계로 만든 것) */
  onExample?: string | null
  /** 커서가 있는 문장(되돌리며 미리보기에 쓴다) */
  statement?: string | null
  /** statement가 PL/SQL 블록(BEGIN … END;)이면 true */
  plsql?: boolean
  /** 데이터를 나눠 계산하는 중 다른 구간으로 넘길 때 */
  onChunk?: (index: number) => void
  tables?: TableInfo[]
  /** 최종 결과를 펼친 행 수(null이면 처음대로)와 바꾸는 함수 */
  resultRows?: number | null
  onResultRows?: (rows: number | null) => void
  /** 최종 결과가 0행일 때 어디서 행이 빠졌는지(물을 수 없는 문장이면 없음) */
  diagnosis?: Load<Diagnosis>
  /** 변화 칸이 커밋된 데이터만 보는 중(DuckDB에서 커밋하지 않은 변경이 있을 때): 결과 칸과 다를 수 있다 */
  committedOnly?: boolean
  /** 최종 결과의 행을 눌러 어느 테이블의 어느 행에서 왔는지 보는 기능(없으면 쓰지 않음) */
  rowTrace?: RowTrace
  /** 이 문장을 아직 미리 계산할 수 없는 이유(예: 실행할 때 값을 묻는 치환 변수). 있으면 그것만 보인다 */
  waitingFor?: string | null
}

/** 입력에 따라 바로 변하는 캔버스. 구조는 즉시, 값은 대표 행이 오면 채운다. */
export default function ChangeCanvas({ shape, samples, connected, tablesLoading = false, onExample = null, statement = null, plsql = false, tables = [], onChunk, resultRows = null, onResultRows, diagnosis, committedOnly = false, rowTrace, waitingFor = null }: Props) {
  return (
    <ResultRows.Provider value={{ rows: resultRows, set: onResultRows }}>
    <RowPick.Provider value={{ selected: rowTrace?.selected ?? null, select: rowTrace?.available ? rowTrace.select : undefined }}>
    <MotionConfig reducedMotion="user">
      <div className="live-canvas">
        {!connected ? (
          <Hint>데이터베이스에 연결하면 입력하는 대로 테이블이 여기서 바뀝니다</Hint>
        ) : tablesLoading ? (
          <Hint>테이블 목록을 불러오는 중입니다</Hint>
        ) : waitingFor ? (
          <Hint>{waitingFor}</Hint>
        ) : (
          <>
            {committedOnly && (
              <p className="live-info committed-only">
                커밋하지 않은 변경이 있어 변화 칸은 커밋된 데이터로 계산합니다(DuckDB). 결과 칸에는 커밋하지 않은 변경까지 보입니다. 커밋하면
                같아집니다.
              </p>
            )}
            {body(shape, samples, onExample, onChunk)}
            {/* 데이터를 바꿀 수 있는 단어가 있어 실행하지 않은 문장도 DB가 해석해 보고 거절했으면 그 오류 */}
            {samples.parsed?.status === 'error' && (
              <div className="live-status">
                <p className="live-error">{samples.parsed.error}</p>
              </div>
            )}
            {rowTrace?.available && rowTrace.selected === null && (
              <p className="live-info row-trace-hint">결과 행을 누르면 그 행이 어느 테이블의 어느 행에서 왔는지 보여 줍니다</p>
            )}
            {rowTrace?.reason && <p className="live-info row-trace-hint">행 추적: {rowTrace.reason}</p>}
            {rowTrace && rowTrace.selected !== null && rowTrace.load && (
              <RowTraceView index={rowTrace.selected} grouped={rowTrace.grouped} load={rowTrace.load} />
            )}
            {diagnosis && <EmptyDiagnosis load={diagnosis} />}
            {statement && <Rehearse key={statement} shape={shape} statement={statement} plsql={plsql} tables={tables} />}
          </>
        )}
      </div>
    </MotionConfig>
    </RowPick.Provider>
    </ResultRows.Provider>
  )
}

/** 되돌리며 미리보기를 쓸 수 있는 문장인지. ddl이면 쓸 수 없는 이유. */
function rehearsable(shape: QueryShape, plsql: boolean): { ok: boolean; risky: boolean; reason: string | null } | null {
  if (plsql) return { ok: true, risky: true, reason: null }
  if (shape.state === 'dml' || shape.state === 'merge' || shape.state === 'insertMulti') return { ok: shape.complete, risky: false, reason: null }
  if (shape.state === 'other' && ['BEGIN', 'DECLARE', 'CALL', 'EXEC', 'EXECUTE'].includes(shape.keyword)) return { ok: true, risky: true, reason: null }
  if (shape.state === 'ddl' && shape.kind !== 'TX') {
    return { ok: false, risky: false, reason: '구조를 바꾸는 문장은 실행하는 순간 자동으로 커밋되어 되돌리며 미리보기를 할 수 없습니다' }
  }
  return null
}

/** 지켜볼 테이블: 문장이 바꾸는 테이블, PL/SQL·호출이면 문장에 이름이 나온 테이블 */
function watched(shape: QueryShape, statement: string, tables: TableInfo[]): string[] {
  const name = (s: Slot) => (s.kind === 'table' ? [s.table.name] : [])
  if (/^\s*(BEGIN|DECLARE)\b/i.test(statement)) return mentioned(statement, tables)
  if (shape.state === 'dml') return name(shape.table)
  if (shape.state === 'merge') return name(shape.target)
  if (shape.state === 'insertMulti') return [...new Set(shape.branches.flatMap((b) => name(b.table)))]
  return mentioned(statement, tables)
}

function mentioned(statement: string, tables: TableInfo[]): string[] {
  const upper = statement.toUpperCase()
  return tables.filter((t) => new RegExp(`(^|[^\\w$#"])${t.name.toUpperCase().replace(/[$#]/g, '\\$&')}($|[^\\w$#"])`).test(upper)).map((t) => t.name)
}

/**
 * (나) 되돌리며 미리보기: 실제로 실행한 뒤 세이브포인트까지 되돌리고, 늘어난·줄어든 행을 보여 준다.
 * 기본 미리보기(가)는 실행하지 않고 추정하지만, 이것은 DB가 실제로 한 일을 그대로 보여 준다.
 */
function Rehearse({ shape, statement, plsql, tables }: { shape: QueryShape; statement: string; plsql: boolean; tables: TableInfo[] }) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'confirm' } | { kind: 'running' } | { kind: 'done'; data: Rehearsal } | { kind: 'error'; error: string }>({ kind: 'idle' })
  const can = rehearsable(shape, plsql)
  if (!can) return null
  const run = () => {
    setState({ kind: 'running' })
    rehearse(statement, watched(shape, statement, tables)).then(
      (data) => setState({ kind: 'done', data }),
      (e: unknown) => setState({ kind: 'error', error: e instanceof Error ? e.message : String(e) }),
    )
  }
  const summary = (d: Rehearsal) => {
    const parts = d.tables.map((t) =>
      t.exact
        ? `${t.table} ${fmt(t.beforeTotal)}행 → ${fmt(t.afterTotal)}행, ${fmt(t.addedCount)}행이 늘고 ${fmt(t.removedCount)}행이 줄었습니다`
        : `${t.table} ${fmt(t.beforeTotal)}행 → ${fmt(t.afterTotal)}행(행이 많아 행 수만 비교했습니다)`,
    )
    const changed = d.tables.some((t) => t.exact && t.addedCount > 0 && t.removedCount > 0) ? '. 값이 바뀐 행은 줄어든 행(이전)과 늘어난 행(이후)에 함께 보입니다' : ''
    const count = parts.length ? parts.join(' / ') : d.updateCount !== null ? `${d.updateCount}행이 바뀌었습니다` : '실행했습니다'
    return `실제로 실행해 본 결과(모두 되돌렸습니다): ${count}${changed}`
  }
  return (
    <div className="rehearse">
      <div className="rehearse-bar">
        <button type="button" className="rehearse-button" disabled={!can.ok || state.kind === 'running'} onClick={() => (can.risky ? setState({ kind: 'confirm' }) : run())}>
          되돌리며 미리보기
        </button>
        <span className="rehearse-hint">{can.reason ?? '실제로 실행해 본 뒤 바로 되돌립니다. 기본 미리보기는 실행하지 않고 추정한 것입니다'}</span>
      </div>
      {state.kind === 'confirm' && (
        <div className="rehearse-confirm" role="group" aria-label="되돌리며 미리보기 확인">
          <p className="live-error">PL/SQL 블록·프로시저를 실제로 실행합니다. 부른 프로시저 안에서 COMMIT하거나 시퀀스 값(NEXTVAL)을 쓰면 그 부분은 되돌려지지 않습니다</p>
          <button type="button" onClick={run}>
            실행하고 되돌리기
          </button>
          <button type="button" onClick={() => setState({ kind: 'idle' })}>
            취소
          </button>
        </div>
      )}
      {state.kind === 'running' && <p className="live-wait">실행해 보고 되돌리는 중</p>}
      {state.kind === 'error' && <p className="live-error">되돌리며 미리보기 오류: {state.error}</p>}
      {state.kind === 'done' && (
        <>
          <div className="live-stage">
            {state.data.tables.flatMap((t) =>
              t.exact
                ? [
                    t.added.length > 0 && (
                      <Table key={`${t.table}-add`} view={{ columns: t.columns, rows: keyed(t.added.map((cells) => ({ cells, tone: 'insert' as Tone })), `${t.table}a`), keyColumn: -1, busy: false, error: null }} label={`${t.table} 늘어난 행`} placeholderRows={0} title={<>{t.table} <span className="alias">늘어난 행 · {t.addedCount}행</span></>} />
                    ),
                    t.removed.length > 0 && (
                      <Table key={`${t.table}-del`} view={{ columns: t.columns, rows: keyed(t.removed.map((cells) => ({ cells, tone: 'delete' as Tone })), `${t.table}r`), keyColumn: -1, busy: false, error: null }} label={`${t.table} 줄어든 행`} placeholderRows={0} title={<>{t.table} <span className="alias">줄어든 행 · {t.removedCount}행</span></>} />
                    ),
                  ]
                : [],
            )}
          </div>
          <div className="live-status" aria-live="polite">
            <p className="live-info">{summary(state.data)}</p>
            {state.data.output?.map((line, k) => (
              <p key={k} className="live-info">
                DBMS_OUTPUT: {line}
              </p>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

const DML_WORDS = {
  DELETE: { label: '지워질 행', tone: 'delete', verb: '삭제됩니다' },
  UPDATE: { label: '바뀔 행', tone: 'change', verb: '바뀝니다' },
  INSERT: { label: '추가될 행', tone: 'insert', verb: '추가됩니다' },
} as const

/**
 * INSERT·UPDATE·DELETE 미리보기. 실행하지 않고 같은 조건의 조회로 물은 결과로
 * 지워질 행(빨강), 바뀔 행(노랑, 칸에 전 → 후), 추가될 행(초록, 값 없는 칸은 기본값)을 보여 준다.
 */
/** 실행하면 DB가 거절할 문장임을 알리는 말(서버와 같은 글) */
const REJECTED = '실행하면 DB가 오류를 냅니다: '

function dmlBody(shape: DmlShape, load: Samples['preview']) {
  // 실행하면 DB가 거절할 이유(키가 겹침, NOT NULL에 NULL, 숫자 자리에 글자)
  const problems = load.status === 'ready' ? (load.data.problems ?? []) : []
  const words = DML_WORDS[shape.kind]
  const slot = shape.table
  let view: TableView | null = null
  let status: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  if (slot.kind === 'table') {
    if (shape.blocked) {
      status = { text: `데이터를 바꿀 수 있는 식(${shape.blocked})이 있어 미리 보여 주지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
    } else if (!shape.complete) {
      status = { text: '바뀔 행을 보려면 문장을 마저 쓰세요', tone: 'wait' }
    } else if (load.status === 'error') {
      // 실행하지 않고 해석만 해 봐도 DB가 거절한 문장이면 오류로 보여 준다
      status = load.error.startsWith(REJECTED)
        ? { text: load.error, tone: 'error' }
        : { text: `미리보기 오류: ${load.error}`, tone: 'info' }
    } else if (load.status === 'ready') {
      const p = load.data
      const rows: Omit<RowView, 'key'>[] =
        shape.kind === 'DELETE'
          ? p.before.map((cells) => ({ cells, tone: 'delete' as Tone }))
          : shape.kind === 'UPDATE'
            ? p.after.map((after, r) => {
                const before = p.before[r] ?? []
                const changed = p.columns.map((c) => p.changed.includes(c))
                return {
                  cells: after.map((v, i) => (changed[i] ? `${show(before[i] ?? null)} → ${show(v)}` : v)),
                  tone: 'change' as Tone,
                  cellClass: changed.map((c) => (c ? 'changed' : undefined)),
                }
              })
            : p.after.map((cells) => {
                const omitted = p.columns.map((c) => p.omitted.includes(c))
                return {
                  cells: cells.map((v, i) => (omitted[i] ? '기본값' : v)),
                  tone: 'insert' as Tone,
                  cellClass: omitted.map((o) => (o ? 'default' : undefined)),
                }
              })
      view = { name: slot.table.name, alias: slot.alias, columns: p.columns, rows: keyed(rows, 'd'), keyColumn: -1, busy: false, error: null }
      const shown = rows.length < p.total ? ` (그중 ${rows.length}행을 보여 줍니다)` : ''
      const run = '실행 버튼을 눌러야 실제로 반영됩니다'
      status =
        p.total === 0
          ? { text: '조건에 맞는 행이 없어 바뀌는 것이 없습니다', tone: 'info' }
          : p.whole
            ? { text: `WHERE가 없어 모든 행(${fmt(p.total)}행)이 ${words.verb}. ${run}${shown}`, tone: 'error' }
            : { text: `${fmt(p.total)}행이 ${words.verb}. ${run}${shown}`, tone: 'info' }
    } else {
      status = { text: '바뀔 행을 찾는 중', tone: 'wait' }
    }
  }
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {view && <Table key={`dml-${shape.kind}-${view.name}`} view={view} label={`${view.name} ${words.label}`} title={<>{title(view.name, view.alias)} <span className="alias">{words.label}</span></>} />}
          {slot.kind === 'table' && !view && <SlotBox key="dml-wait" title={`${slot.table.name} ${words.label}`} />}
          {slot.kind === 'waiting' && <SlotBox key="dml-table-wait" title="테이블 이름 입력 대기" />}
          {slot.kind === 'typing' && <SlotBox key="dml-typing" title="테이블 이름 입력 중" text={slot.text} />}
          {slot.kind === 'unknown' && <SlotBox key="dml-unknown" title="테이블 목록에 없는 이름" text={slot.text} />}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        {status && <p className={status.tone === 'error' ? 'live-error' : status.tone === 'wait' ? 'live-wait' : 'live-info'}>{status.text}</p>}
        {problems.map((p) => (
          <p key={p} className="live-error">
            {REJECTED}
            {p}
          </p>
        ))}
      </div>
    </>
  )
}

const DDL_LABEL: Record<DdlShape['kind'], string> = {
  CREATE_TABLE: 'CREATE TABLE',
  CREATE_VIEW: 'CREATE VIEW',
  DROP: 'DROP',
  TRUNCATE: 'TRUNCATE',
  ADD_COLUMN: 'ALTER TABLE',
  DROP_COLUMN: 'ALTER TABLE',
  MODIFY: 'ALTER TABLE',
  CONSTRAINT: 'ALTER TABLE',
  RENAME: 'RENAME',
  RENAME_COLUMN: 'ALTER TABLE',
  INDEX: 'CREATE INDEX',
  SEQUENCE: 'CREATE SEQUENCE',
  TX: '트랜잭션',
}

/** 제약 이름: PRIMARY KEY (A, B), CHECK (식), NOT NULL (A), FOREIGN KEY (A) → T (B) */
function constraintLabel(c: DdlConstraint): string {
  const cols = c.columns.join(', ')
  switch (c.kind) {
    case 'PRIMARY':
      return `PRIMARY KEY (${cols})`
    case 'UNIQUE':
      return `UNIQUE (${cols})`
    case 'CHECK':
      return `CHECK (${c.check})`
    case 'NOT_NULL':
      return `NOT NULL (${cols})`
    case 'FOREIGN':
      return `FOREIGN KEY (${cols}) → ${c.refTable} (${c.refColumns.join(', ')})`
  }
}

function txText(d: DdlShape): string {
  const sp = d.target[0]
  if (d.name === 'COMMIT') return 'COMMIT: 지금까지의 변경을 확정합니다. 확정한 뒤에는 ROLLBACK으로 되돌릴 수 없습니다'
  if (d.name === 'SAVEPOINT') return `SAVEPOINT ${sp}: 지금 위치에 표시를 남겨, 나중에 ROLLBACK TO ${sp}로 여기까지 되돌릴 수 있습니다`
  return sp ? `ROLLBACK TO ${sp}: 세이브포인트 ${sp} 뒤의 변경만 되돌립니다` : 'ROLLBACK: 마지막 COMMIT 뒤의 변경을 모두 되돌립니다'
}

/**
 * 구조를 바꾸는 문장 미리보기. 실행하지 않고 지금 테이블(대표 행)과 DB에 물어 본 값으로 바뀐 뒤의 모습을 보여 준다.
 */
function ddlBody(d: DdlShape, samples: Samples) {
  type Status = { text: string; tone: 'wait' | 'error' | 'info' }
  const lines: Status[] = []
  let view: { key: string; label: string; title: React.ReactNode; view: Omit<TableView, 'name' | 'alias'> } | null = null
  const slot = d.table
  const baseLoad = samples.base
  const baseData = baseLoad.status === 'ready' ? baseLoad.data : null
  const tableName = slot?.kind === 'table' ? slot.table.name : d.name
  const plainRows = (tone: Tone) => (baseData ? keyed(baseData.rows.map((cells) => ({ cells, tone })), 'b') : [])
  const make = (key: string, label: string, sub: string, v: Omit<TableView, 'name' | 'alias' | 'keyColumn' | 'busy' | 'error'> & { pick?: boolean[] | null }) => ({
    key,
    label: `${label} ${sub}`,
    title: <>{label} <span className="alias">{sub}</span></>,
    view: { keyColumn: -1, busy: false, error: null, pick: null, ...v },
  })
  const loadError = (l: Load<unknown>) => (l.status === 'error' ? l.error : null)

  if (d.kind === 'TX') {
    lines.push({ text: txText(d), tone: 'info' })
  } else if (!d.complete) {
    lines.push({ text: `${DDL_LABEL[d.kind]} 입력 중`, tone: 'wait' })
  } else if (d.blocked) {
    lines.push({ text: `데이터를 바꿀 수 있는 식(${d.blocked})이 있어 미리 보여 주지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' })
  } else if (d.issue && d.kind !== 'CREATE_TABLE') {
    lines.push({ text: d.issue, tone: 'error' })
  } else {
    if (d.issue) lines.push({ text: d.issue, tone: 'error' })
    const err = loadError(baseLoad) ?? loadError(samples.ddl) ?? loadError(samples.result)
    switch (d.kind) {
      case 'CREATE_TABLE':
      case 'CREATE_VIEW': {
        const sub = d.kind === 'CREATE_TABLE' ? '새 테이블' : '새 뷰'
        if (d.asSelect) {
          const r = samples.result
          if (r.status === 'ready') {
            view = make('ddl-new', d.name, sub, { columns: r.data.columns, rows: keyed(r.data.rows.map((cells) => ({ cells, tone: (d.kind === 'CREATE_TABLE' ? 'insert' : 'plain') as Tone })), 'n') })
            lines.push(
              d.kind === 'CREATE_TABLE'
                ? { text: `CREATE TABLE … AS SELECT: SELECT 결과 ${fmt(r.data.total)}행을 그대로 담은 새 테이블 ${d.name}가 생깁니다`, tone: 'info' }
                : { text: `CREATE VIEW: 데이터를 복사하지 않고, ${d.name}를 부를 때마다 이 SELECT를 실행합니다(지금 ${fmt(r.data.total)}행)`, tone: 'info' },
            )
          } else if (r.status === 'error') {
            lines.push({ text: `SQL 오류: ${r.error}`, tone: 'error' })
          } else {
            lines.push({ text: 'SELECT를 실행해 담길 행을 찾는 중', tone: 'wait' })
          }
        } else {
          view = make('ddl-new', d.name, sub, { columns: d.columns.map((c) => c.name), rows: [] })
          lines.push({ text: `CREATE TABLE: 컬럼 ${d.columns.length}개짜리 빈 테이블 ${d.name}가 생깁니다`, tone: 'info' })
        }
        break
      }
      case 'DROP':
      case 'TRUNCATE': {
        if (!slot) {
          lines.push({ text: `DROP ${d.target[0] ?? ''}: ${d.name}가 사라집니다. 테이블의 데이터는 그대로입니다`, tone: 'info' })
          break
        }
        if (baseData) view = make('ddl-drop', tableName, '지워질 행', { columns: baseData.columns, rows: plainRows('delete') })
        lines.push(
          d.kind === 'TRUNCATE'
            ? { text: `TRUNCATE: 구조는 남기고 ${tableName}의 모든 행을 지웁니다. 자동으로 커밋되어 ROLLBACK으로 되돌릴 수 없습니다`, tone: 'error' }
            : { text: `DROP TABLE: ${tableName} 테이블이 구조·데이터와 함께 사라집니다. 오라클은 PURGE를 쓰지 않았다면 FLASHBACK TABLE로 되살릴 수 있습니다`, tone: 'error' },
        )
        break
      }
      case 'ADD_COLUMN': {
        const a = samples.ddl
        const col = d.columns[0]
        if (a.status === 'ready' && 'value' in a.data) {
          const p = a.data
          view = make('ddl-add', tableName, '새 컬럼', {
            columns: [...p.columns, col.name],
            rows: keyed(p.rows.map((cells) => ({ cells: [...cells, p.value], tone: 'plain' as Tone })), 'a'),
            fresh: [...p.columns.map(() => false), true],
          })
          if (d.notNull && !d.defaultValue && p.total > 0) {
            lines.push({ text: `기존 행이 ${fmt(p.total)}개 있어 DEFAULT 없이 NOT NULL 컬럼을 추가하면 DB가 오류를 냅니다`, tone: 'error' })
          } else {
            lines.push({
              text: d.defaultValue
                ? `ADD ${col.name}: 기존 ${fmt(p.total)}행의 새 컬럼은 DEFAULT ${d.defaultValue} 값(${show(p.value)})으로 채워집니다`
                : `ADD ${col.name}: 기존 ${fmt(p.total)}행의 새 컬럼은 NULL로 채워집니다`,
              tone: 'info',
            })
          }
        } else if (!err) {
          lines.push({ text: '새 컬럼에 들어갈 값을 계산하는 중', tone: 'wait' })
        }
        break
      }
      case 'CONSTRAINT':
      case 'INDEX': {
        const c = samples.ddl
        const label = d.constraint ? constraintLabel(d.constraint) : `UNIQUE INDEX (${d.target.join(', ')})`
        if (d.kind === 'INDEX') {
          lines.push({ text: `INDEX ${d.name}: ${d.target.join(', ')} 값으로 행을 빨리 찾는 목차를 만듭니다. 데이터는 그대로입니다`, tone: 'info' })
          if (baseData && !d.unique) {
            view = make('ddl-index', tableName, '대표 행', { columns: baseData.columns, rows: plainRows('plain'), pick: baseData.columns.map((x) => d.target.includes(x.toUpperCase())) })
          }
          if (!d.unique) break
        }
        if (c.status === 'ready' && 'violating' in c.data) {
          const p = c.data
          if (p.violating > 0) {
            view = make('ddl-bad', tableName, '제약을 어기는 행', { columns: p.columns, rows: keyed(p.rows.map((cells) => ({ cells, tone: 'delete' as Tone })), 'v') })
            lines.push({ text: `${label}: ${fmt(p.total)}행 중 ${fmt(p.violating)}행이 어겨 DB가 제약을 추가하지 않습니다(빨간 행)`, tone: 'error' })
          } else {
            if (baseData) view = make('ddl-ok', tableName, '대표 행', { columns: baseData.columns, rows: plainRows('match') })
            lines.push({ text: `${label}: ${fmt(p.total)}행 모두 지켜 제약이 추가됩니다`, tone: 'info' })
          }
        } else if (!err) {
          lines.push({ text: '제약을 어기는 행을 찾는 중', tone: 'wait' })
        }
        break
      }
      case 'DROP_COLUMN':
      case 'MODIFY': {
        if (baseData) {
          const hit = baseData.columns.map((x) => d.target.includes(x.toUpperCase()))
          view = make('ddl-cols', tableName, d.kind === 'DROP_COLUMN' ? '지워질 컬럼' : '바뀔 컬럼', {
            columns: baseData.columns,
            rows: plainRows('plain'),
            pick: d.kind === 'DROP_COLUMN' ? hit.map((h) => !h) : hit,
          })
        }
        lines.push(
          d.kind === 'DROP_COLUMN'
            ? { text: `DROP COLUMN: ${d.target.join(', ')} 컬럼이 모든 행에서 사라집니다(흐린 컬럼)`, tone: 'error' }
            : { text: `MODIFY: ${d.target.join(', ')} 컬럼의 정의가 바뀝니다. 지금 값이 새 정의에 맞지 않으면 DB가 오류를 냅니다`, tone: 'info' },
        )
        break
      }
      case 'RENAME':
      case 'RENAME_COLUMN': {
        if (baseData) {
          const columns = d.kind === 'RENAME_COLUMN' ? baseData.columns.map((x) => (x.toUpperCase() === d.target[0] ? d.target[1] : x)) : baseData.columns
          view = make('ddl-rename', d.kind === 'RENAME' ? d.name : tableName, '대표 행', {
            columns,
            rows: plainRows('plain'),
            fresh: d.kind === 'RENAME_COLUMN' ? columns.map((x) => x === d.target[1]) : null,
          })
        }
        lines.push({
          text: d.kind === 'RENAME' ? `이름이 ${tableName}에서 ${d.name}로 바뀝니다. 데이터는 그대로입니다` : `컬럼 이름이 ${d.target[0]}에서 ${d.target[1]}로 바뀝니다. 값은 그대로입니다`,
          tone: 'info',
        })
        break
      }
      case 'SEQUENCE': {
        const q = d.sequence ?? { start: 1, step: 1 }
        view = make('ddl-seq', d.name, 'NEXTVAL', { columns: ['번째', 'NEXTVAL'], rows: keyed([0, 1, 2, 3, 4].map((k) => ({ cells: [k + 1, q.start + k * q.step], tone: 'insert' as Tone })), 's') })
        lines.push({ text: `SEQUENCE ${d.name}: NEXTVAL을 부를 때마다 ${q.start}부터 ${q.step}씩 바뀌는 번호를 줍니다`, tone: 'info' })
        break
      }
    }
    if (err) lines.push({ text: `미리보기 오류: ${err}`, tone: 'error' })
  }
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {view && <Table key={view.key} view={view.view} label={view.label} title={view.title} placeholderRows={0} />}
          {slot?.kind === 'unknown' && <SlotBox key="ddl-unknown" title="테이블 목록에 없는 이름" text={slot.text} />}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        {lines.map((l) => (
          <p key={l.text} className={l.tone === 'error' ? 'live-error' : l.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {l.text}
          </p>
        ))}
      </div>
    </>
  )
}

const RUN_NOTE = '실행 버튼을 눌러야 실제로 반영됩니다'

/** MERGE: 대상 테이블에서 짝이 맞아 바뀌는 행(이전 → 이후), DELETE WHERE로 지워지는 행, 짝이 없어 새로 들어가는 행 */
function mergeBody(m: MergeShape, samples: Samples) {
  type Status = { text: string; tone: 'wait' | 'error' | 'info' }
  let status: Status
  let view: Omit<TableView, 'name' | 'alias'> | null = null
  const load = samples.change
  const target = m.target
  const name = target.kind === 'table' ? target.table.name : ''
  const baseData = samples.base.status === 'ready' ? samples.base.data : null
  if (target.kind === 'unknown') {
    status = { text: `${target.text}라는 테이블이 없어 DB가 오류를 냅니다`, tone: 'error' }
  } else if (m.blocked) {
    status = { text: `데이터를 바꿀 수 있는 식(${m.blocked})이 있어 미리 보여 주지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
  } else if (!m.complete) {
    status = { text: 'MERGE 입력 중: USING … ON (…) WHEN MATCHED / NOT MATCHED를 마저 쓰면 바뀔 행이 보입니다', tone: 'wait' }
  } else if (load.status === 'error') {
    status = { text: `미리보기 오류: ${load.error}`, tone: 'error' }
  } else if (load.status === 'ready' && 'insertedTotal' in load.data) {
    const p = load.data
    const changed = p.columns.map((c) => p.changed.includes(c))
    const rows: Omit<RowView, 'key'>[] = [
      ...p.after.map((after, r) => ({
        cells: after.map((v, i) => (changed[i] ? `${show(p.before[r]?.[i] ?? null)} → ${show(v)}` : v)),
        tone: (p.deleted?.[r] ? 'delete' : 'change') as Tone,
        cellClass: changed.map((c) => (c ? 'changed' : undefined)),
      })),
      ...p.inserted.map((cells) => ({
        cells: cells.map((v, i) => (p.omitted.includes(p.columns[i]) ? '기본값' : v)),
        tone: 'insert' as Tone,
        cellClass: p.columns.map((c) => (p.omitted.includes(c) ? 'default' : undefined)),
      })),
    ]
    view = { columns: p.columns, rows: keyed(rows, 'm'), keyColumn: -1, busy: false, error: null }
    const del = p.deletedTotal ? `(그중 ${fmt(p.deletedTotal)}행은 DELETE WHERE로 지워짐)` : ''
    if (p.duplicateTargets > 0) {
      status = {
        text: `원본의 여러 행과 짝이 맞는 ${name} 행이 ${p.duplicateTargets}행 있어, 어느 값으로 바꿀지 정할 수 없으므로 DB가 MERGE를 거부합니다(오라클 ORA-30926). ON 조건이 대상 한 행에 원본 한 행만 맞도록 고치세요`,
        tone: 'error',
      }
    } else {
    const parts = [
      p.changed.length ? `짝이 맞는 ${fmt(p.updatedTotal)}행은 바뀌고${del}` : '',
      m.insertValues.length ? `짝이 없는 ${fmt(p.insertedTotal)}행은 새로 들어갑니다` : '',
    ].filter(Boolean)
    status = { text: `MERGE: ${parts.join(', ')}. ${RUN_NOTE}`, tone: 'info' }
    }
  } else {
    status = { text: '바뀔 행을 찾는 중', tone: 'wait' }
  }
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {!view && baseData && (
            <Table key="merge-base" view={{ columns: baseData.columns, rows: keyed(baseData.rows.map((cells) => ({ cells, tone: 'plain' as Tone })), 'b'), keyColumn: -1, busy: false, error: null }} label={`${name} 대표 행`} title={title(name, m.targetAlias)} />
          )}
          {view && <Table key="merge-result" view={view} label={`${name} MERGE 결과`} title={<>{title(name, m.targetAlias)} <span className="alias">MERGE 결과</span></>} placeholderRows={0} />}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        <p className={status.tone === 'error' ? 'live-error' : status.tone === 'wait' ? 'live-wait' : 'live-info'}>{status.text}</p>
      </div>
    </>
  )
}

/** INSERT ALL·FIRST: INTO마다 들어갈 행 */
function insertMultiBody(m: InsertMultiShape, samples: Samples) {
  type Status = { text: string; tone: 'wait' | 'error' | 'info' }
  let status: Status
  const load = samples.change
  const data = load.status === 'ready' && 'sourceTotal' in load.data ? load.data : null
  const unknown = m.branches.find((b) => b.table.kind === 'unknown')
  if (unknown && unknown.table.kind === 'unknown') {
    status = { text: `${unknown.table.text}라는 테이블이 없어 DB가 오류를 냅니다`, tone: 'error' }
  } else if (m.blocked) {
    status = { text: `데이터를 바꿀 수 있는 식(${m.blocked})이 있어 미리 보여 주지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
  } else if (!m.complete) {
    status = { text: `INSERT ${m.mode} 입력 중: INTO …와 마지막 SELECT를 마저 쓰면 들어갈 행이 보입니다`, tone: 'wait' }
  } else if (load.status === 'error') {
    status = { text: `미리보기 오류: ${load.error}`, tone: 'error' }
  } else if (data) {
    const how = m.mode === 'FIRST' ? '처음 맞는 WHEN 하나에만' : m.branches.some((b) => b.when) ? '맞는 WHEN마다 모두' : '모든 INTO에 한 번씩'
    status = { text: `INSERT ${m.mode}: SELECT 결과 ${fmt(data.sourceTotal)}행을 ${how} 넣습니다 — ${data.branches.map((b) => `${b.table} ${fmt(b.total)}행`).join(', ')}. ${RUN_NOTE}`, tone: 'info' }
  } else {
    status = { text: '들어갈 행을 찾는 중', tone: 'wait' }
  }
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {data &&
            data.branches.map((b, k) => {
              const branch = m.branches[k]
              const sub = branch?.when ? `WHEN ${branch.when}` : branch?.else ? 'ELSE' : `${k + 1}번째 INTO`
              const rows = keyed(
                b.rows.map((cells) => ({ cells: cells.map((v, i) => (b.omitted.includes(b.columns[i]) ? '기본값' : v)), tone: 'insert' as Tone, cellClass: b.columns.map((c) => (b.omitted.includes(c) ? 'default' : undefined)) })),
                `i${k}`,
              )
              return (
                <Table
                  key={`into-${k}`}
                  view={{ columns: b.columns, rows, keyColumn: -1, busy: false, error: null }}
                  label={`${b.table} ${sub}`}
                  placeholderRows={0}
                  title={<>{b.table} <span className="alias">{sub} · {fmt(b.total)}행</span></>}
                />
              )
            })}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        <p className={status.tone === 'error' ? 'live-error' : status.tone === 'wait' ? 'live-wait' : 'live-info'}>{status.text}</p>
      </div>
    </>
  )
}

type SetOpShape = Extract<QueryShape, { state: 'setop' }>

/** 집합 연산이 하는 일 */
function setopText(ops: string[], data: SetOpSample): string {
  const totals = data.branches.map((b) => b.total)
  if (ops.length > 1) {
    return `${ops.join(', ')}: DB의 규칙대로 차례로 적용했습니다(오라클은 왼쪽부터 차례로, 다른 DB는 INTERSECT를 먼저). 결과 ${fmt(data.total)}행`
  }
  const [a, b] = totals
  switch (ops[0]) {
    case 'UNION ALL':
      return `UNION ALL: 두 SELECT의 행을 그대로 이어 붙입니다. 결과 ${fmt(data.total)}행 = ${fmt(a)} + ${fmt(b)}`
    case 'UNION':
    case 'UNION DISTINCT':
      return `UNION: 이어 붙인 뒤 같은 행은 하나만 남깁니다. ${fmt(a + b)}행 중 ${fmt(a + b - data.total)}행이 합쳐져 결과 ${fmt(data.total)}행`
    case 'INTERSECT':
    case 'INTERSECT DISTINCT':
    case 'INTERSECT ALL':
      return `INTERSECT: 두 SELECT 모두에 있는 행만 남습니다. 흐린 행은 다른 쪽에 없어 빠지는 행입니다. 결과 ${fmt(data.total)}행`
    default:
      return `${ops[0]}: 첫째 SELECT에서 둘째 SELECT에도 있는 행을 뺍니다. 흐린 행이 빠지는 행입니다. 결과 ${fmt(data.total)}행`
  }
}

type ReadQueryShape = Extract<QueryShape, { state: 'query' }>

/** SELECT로 시작하지 않는 조회: DB가 문장 전체를 실행한 결과 표가 입력할 때마다 바뀐다. */
function queryBody(shape: ReadQueryShape, load: Samples['result']) {
  const data = load.status === 'ready' ? load.data : null
  let status: { text: string; tone: 'wait' | 'error' | 'info' }
  if (shape.result.blocked) {
    status = { text: `데이터를 바꿀 수 있는 단어(${shape.result.blocked})가 있어 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
  } else if (load.status === 'error') {
    // 다 쓰지 않은 것 같아도 입력이 멈추면 DB가 판정한다
    status = { text: `SQL 오류: ${load.error}`, tone: 'error' }
  } else if (data) {
    status = { text: `${shape.keyword}: DB가 문장 전체를 실행한 결과입니다. 전체 ${fmt(data.total)}행`, tone: 'info' }
  } else if (!shape.result.complete) {
    status = { text: `${shape.keyword} 문장을 마저 쓰면 DB가 실행한 결과가 여기에 나타납니다`, tone: 'wait' }
  } else {
    status = { text: 'DB가 실행하는 중', tone: 'wait' }
  }
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {data && (
            <Table
              key="final"
              view={{ columns: data.columns, rows: keyed(data.rows.map((cells) => ({ cells, tone: 'plain' as Tone })), 'f'), keyColumn: -1, busy: false, error: null, pick: null }}
              label="최종 결과"
              placeholderRows={0}
              scrollTall
              title={
                <span className="combined-title">
                  최종 결과 <ResultCaption total={data.total} shown={data.rows.length} />
                </span>
              }
            />
          )}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        <p className={status.tone === 'error' ? 'live-error' : status.tone === 'wait' ? 'live-wait' : 'live-info'}>{status.text}</p>
      </div>
    </>
  )
}

function setopBody(shape: SetOpShape, load: Samples['setop'], whole: Samples['result']) {
  const label = [...new Set(shape.ops)].join('·')
  let status: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  const data = load.status === 'ready' ? load.data : null
  // 다 쓰지 않은 것 같은 문장도 입력이 멈추면 DB가 문장 전체를 판정한다
  const judged = !shape.complete && whole.status === 'ready' ? whole.data : null
  if (shape.blocked) {
    status = { text: `데이터를 바꿀 수 있는 단어(${shape.blocked})가 있어 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
  } else if (!shape.complete && whole.status === 'error') {
    status = { text: `${label} 오류: ${whole.error}`, tone: 'error' }
  } else if (judged) {
    status = { text: `${label}: DB가 문장 전체를 실행한 결과입니다. 전체 ${fmt(judged.total)}행`, tone: 'info' }
  } else if (!shape.complete) {
    const n = shape.branches.findIndex((b) => !b.complete)
    status = { text: `${label}: ${n + 1}번째 SELECT를 마저 쓰면 결과를 합칩니다`, tone: 'wait' }
  } else if (load.status === 'error') {
    status = { text: `${label} 오류: ${load.error}`, tone: 'error' }
  } else if (data) {
    status = { text: setopText(shape.ops, data), tone: 'info' }
  } else {
    status = { text: 'SELECT마다 실행해 합치는 중', tone: 'wait' }
  }
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {data &&
            data.branches.map((b, k) => {
              const name = `${k + 1}번째 SELECT 결과`
              const rows = keyed(b.rows.map((cells, i) => ({ cells, tone: (b.inResult[i] ? 'plain' : 'dim') as Tone })), `b${k}`)
              return (
                <Table
                  key={`branch-${k}`}
                  view={{ columns: b.columns, rows, keyColumn: -1, busy: false, error: null, pick: null }}
                  label={name}
                  placeholderRows={0}
                  title={
                    <span className="combined-title">
                      {name} <span className="alias">전체 {fmt(b.total)}행{k > 0 ? ` · ${shape.ops[k - 1]}` : ''}</span>
                    </span>
                  }
                />
              )
            })}
          {!data && shape.branches.map((b, k) => <SlotBox key={`branch-wait-${k}`} title={`${k + 1}번째 SELECT`} text={b.complete ? '실행 대기' : '입력 중'} />)}
          {judged && (
            <Table
              key="setop-judged"
              view={{ columns: judged.columns, rows: keyed(judged.rows.map((cells) => ({ cells, tone: 'match' as Tone })), 'j'), keyColumn: -1, busy: false, error: null, pick: null }}
              label={`${label} 결과`}
              placeholderRows={0}
              scrollTall
              title={
                <span className="combined-title">
                  {label} 결과 <ResultCaption total={judged.total} shown={judged.rows.length} />
                </span>
              }
            />
          )}
          {data && (
            <Table
              key="setop-result"
              view={{ columns: data.columns, rows: keyed(data.rows.map((cells) => ({ cells, tone: 'match' as Tone })), 'r'), keyColumn: -1, busy: false, error: null, pick: null }}
              label={`${label} 결과`}
              placeholderRows={0}
              scrollTall
              title={
                <span className="combined-title">
                  {label} 결과 <ResultCaption total={data.total} shown={data.rows.length} />
                </span>
              }
            />
          )}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        {status && <p className={status.tone === 'error' ? 'live-error' : status.tone === 'wait' ? 'live-wait' : 'live-info'}>{status.text}</p>}
      </div>
    </>
  )
}

/** 분석 함수가 하는 일 */
function windowText(w: { func: string; partition: string[]; order: { expr: string; dir: string | null; nulls: string | null }[]; frame: boolean }, data: WindowSample): string {
  const part = w.partition.length ? `같은 ${w.partition.join(', ')}끼리(파티션 ${data.partitions}개)` : '전체 행을 하나의 파티션으로'
  const ord = w.order.length
    ? ` ${w.order.map((o) => [o.expr, o.dir, o.nulls ? `NULLS ${o.nulls}` : null].filter(Boolean).join(' ')).join(', ')} 순서로`
    : ''
  const what: Record<string, string> = {
    ROW_NUMBER: '1부터 번호를 매깁니다',
    RANK: '순위를 매깁니다(같은 값은 같은 순위, 다음 순위는 건너뜀)',
    DENSE_RANK: '순위를 매깁니다(같은 값은 같은 순위, 건너뛰지 않음)',
    NTILE: '고르게 나눈 묶음 번호를 매깁니다',
    LAG: '앞 행의 값을 가져옵니다',
    LEAD: '뒤 행의 값을 가져옵니다',
    FIRST_VALUE: '첫 행의 값을 가져옵니다',
    LAST_VALUE: '창의 마지막 행 값을 가져옵니다',
    PERCENT_RANK: '백분위 순위를 계산합니다',
    CUME_DIST: '누적 분포를 계산합니다',
  }
  const agg = ['SUM', 'AVG', 'COUNT', 'MIN', 'MAX'].includes(w.func)
  const body =
    what[w.func] ??
    (agg ? (w.order.length || w.frame ? `${w.func} 값을 창 범위까지 누적해 계산합니다` : `${w.func} 값을 파티션 전체로 계산합니다`) : `${w.func} 값을 계산합니다`)
  return `${w.func} … OVER: ${part}${ord} ${body}. GROUP BY와 달리 행이 줄지 않습니다. 값은 전체 ${fmt(data.total)}행으로 DB가 계산했습니다`
}

/** 화면에 쓸 테이블 이름. 인라인 뷰는 '인라인 뷰'. */
const displayName = (slot: Slot) =>
  slot.kind === 'table' ? (slot.cte ?? (slot.subquery ? '인라인 뷰' : slot.table.name)) : slot.kind === 'derived' ? (slot.cte ?? '인라인 뷰') : ''

/** 조인을 쓴 모양 그대로의 이름 */
function joinLabel(j: JoinShape): string {
  if (j.how === 'CROSS' || j.how === 'COMMA') return 'CROSS JOIN'
  if (j.how === 'NATURAL') return `NATURAL ${j.kind} JOIN`
  if (j.how === 'PLUS') return `${j.kind} JOIN (+)`
  return `${j.kind} JOIN`
}

/** 짝을 정한 방식 설명. 단순한 = 조건 하나면 설명하지 않는다(연결선이 말해 준다). */
function joinExplain(j: JoinShape, leftName = '앞 테이블'): string | null {
  if (j.how === 'PLUS') {
    const right = j.call ?? '뒤 테이블'
    const [marked, kept] = j.kind === 'LEFT' ? [right, leftName] : [leftName, right]
    return `(+) 표기: ${marked} 쪽에 (+)를 붙여, 짝이 없는 ${kept} 행도 ${marked} 칸을 NULL로 채워 남기는 ${j.kind} JOIN입니다(${j.kind} JOIN … ON ${j.cond}와 같음)`
  }
  const names = j.using.map((u) => u.name).join(', ')
  if (j.how === 'COMMA') return '쉼표로 이은 테이블은 조건 없이 모든 조합(CROSS JOIN)을 만든 뒤 WHERE로 거릅니다'
  if (j.how === 'CROSS') return 'CROSS JOIN: 조건 없이 왼쪽의 모든 행이 오른쪽의 모든 행과 하나씩 짝을 이룹니다(왼쪽 행 수 × 오른쪽 행 수)'
  if (j.how === 'NATURAL' && j.cross) return 'NATURAL JOIN인데 이름이 같은 컬럼이 없어 모든 조합(CROSS JOIN)이 됩니다'
  if (j.how === 'NATURAL') return `NATURAL JOIN: 이름이 같은 컬럼(${names})끼리 값이 같은 행을 짝지었습니다. 결과에는 그 컬럼이 한 번만 나옵니다`
  if (j.how === 'USING') return `USING (${names}): 두 쪽의 ${names} 값이 같은 행끼리 짝지었습니다. 결과에는 그 컬럼이 한 번만 나옵니다`
  if (!j.on) return 'ON 조건을 DB가 행 쌍마다 판정해 짝을 정했습니다'
  return null
}

/** 조인을 기다릴 때의 안내 */
function joinWait(j: JoinShape): string {
  if (j.how === 'USING') return 'USING (컬럼) 입력 대기'
  if (j.how === 'NATURAL') return '이름이 같은 컬럼을 찾는 중'
  return 'ON 조건 입력 대기'
}

/** 앞에서 이은 결과의 컬럼마다 고른 것인지(테이블마다 고른 컬럼을 이어 붙인다). */
function chainPick(columns: string[], slots: Slot[], sides: ('all' | string[] | undefined)[]): boolean[] | null {
  if (sides.every((x) => x === undefined)) return null
  const out: boolean[] = []
  let at = 0
  slots.forEach((slot, k) => {
    const n = slot.kind === 'table' ? slot.table.columns.length : 0
    const side = sides[k]
    for (let c = at; c < at + n && c < columns.length; c++) out.push(side === undefined ? true : side === 'all' || side.includes(columns[c]))
    at += n
  })
  while (out.length < columns.length) out.push(true)
  return out
}

/** WHERE 속 서브쿼리가 하는 일 */
function subqueryText(q: SubqueryUse, data: SubquerySample | null): string {
  const n = data ? `${fmt(data.total)}행` : ''
  if (q.correlated) {
    const what = q.role === 'EXISTS' || q.role === 'NOT EXISTS' ? q.role : `${q.role === 'SCALAR' ? '비교' : q.role} 서브쿼리`
    return `상관 서브쿼리(${what}): 바깥 행마다 그 행의 값을 넣어 다시 실행합니다. 행마다 통과 여부는 DB가 판정했습니다`
  }
  switch (q.role) {
    case 'IN':
      return `IN (서브쿼리): DB가 서브쿼리를 먼저 실행한 결과 ${n} 중 하나와 같은 값을 가진 행만 남습니다`
    case 'NOT IN':
      return `NOT IN (서브쿼리): 서브쿼리 결과 ${n} 어느 것과도 같지 않은 행만 남습니다. 결과에 NULL이 하나라도 있으면 어떤 행도 남지 않습니다`
    case 'EXISTS':
      return `EXISTS: 서브쿼리 결과가 ${n}이라 ${data && data.total > 0 ? '모든 행이 남습니다' : '모든 행이 빠집니다'}(바깥 행을 부르지 않는 서브쿼리)`
    case 'NOT EXISTS':
      return `NOT EXISTS: 서브쿼리 결과가 ${n}이라 ${data && data.total > 0 ? '모든 행이 빠집니다' : '모든 행이 남습니다'}(바깥 행을 부르지 않는 서브쿼리)`
    case 'SCALAR':
      return data && data.total > 1
        ? `비교 서브쿼리가 ${n}을 돌려줍니다. 값 하나와 비교하는 자리라 실행하면 오류가 납니다`
        : '비교 서브쿼리: DB가 먼저 실행한 값 하나와 비교합니다'
    case 'ANY':
    case 'ALL':
      return `${q.role} (서브쿼리): 서브쿼리 결과 ${n}${q.role === 'ANY' ? ' 중 하나라도' : ' 모두와'} 비교가 맞는 행만 남습니다`
    default:
      return `서브쿼리: DB가 먼저 실행한 결과 ${n}`
  }
}

function body(shape: QueryShape, samples: Samples, onExample: string | null, onChunk?: (index: number) => void) {
  if (shape.state === 'empty') return <Hint>FROM 뒤에 테이블 이름을 쓰면 여기에 나타납니다</Hint>
  if (shape.state === 'dml') return dmlBody(shape, samples.preview)
  if (shape.state === 'ddl') return ddlBody(shape, samples)
  if (shape.state === 'merge') return mergeBody(shape, samples)
  if (shape.state === 'insertMulti') return insertMultiBody(shape, samples)
  if (shape.state === 'other') {
    return <Hint>{shape.keyword} 문장은 실행 버튼을 눌러야 반영됩니다. 입력 중에는 SELECT만 미리 보여 줍니다</Hint>
  }
  if (shape.state === 'setop') return setopBody(shape, samples.setop, samples.result)
  if (shape.state === 'query') return queryBody(shape, samples.result)
  const subKey = (sql: string) => subqueryKey(shape.with, sql)
  const join = shape.join
  const on = join?.on ?? null
  const base = shape.base
  const rightSlot = join?.table
  const prior = shape.prior
  // 셋 이상 이을 때는 앞에서 이은 결과가 왼쪽이다.
  const chainSlots: Slot[] = [base, ...prior.map((p) => p.table)]
  const chained = prior.length > 0
  const chainName = chainSlots.map(displayName).join(' ⋈ ')
  const chainOk = prior.every(joinReady)
  const ready = !!join && joinReady(join) && chainOk && base.kind === 'table'
  const joinPending = !!join && !ready

  // 모두 *이면 강조할 것이 없으므로 고르지 않은 것과 같이 본다.
  const allPicked = !!shape.picked && shape.picked.base === 'all' && shape.picked.join === 'all' && (shape.picked.prior ?? []).every((x) => x === 'all')
  const picked = shape.picked && !allPicked ? shape.picked : null
  const leftPick = (columns: string[]) =>
    chained ? (picked ? chainPick(columns, chainSlots, [picked.base, ...(picked.prior ?? [])]) : null) : pickFlags(columns, picked?.base ?? null)
  let left: TableView | null = null
  if (chained && base.kind === 'table') {
    const chain = samples.chain
    const columns = chainSlots.flatMap((sl) => (sl.kind === 'table' ? sl.table.columns.map((c) => c.name) : []))
    const lastPrior = prior[prior.length - 1]
    let rows: RowView[] = []
    let cols = columns
    if (chain.status === 'ready') {
      const blank: TableView = { name: '', alias: null, columns: [], rows: [], keyColumn: -1, busy: false, error: null }
      const v = joinView(lastPrior.kind, chain.data, blank, blank)
      cols = v.combined.columns
      rows = keyed(v.combined.rows.map((r) => ({ cells: r.cells, tone: 'plain' as Tone })), 'r')
    }
    left = {
      name: chainName,
      alias: null,
      columns: cols,
      rows,
      keyColumn: on ? cols.indexOf(on.left) : -1,
      pick: leftPick(cols),
      busy: chain.status === 'loading',
      error: chain.status === 'error' ? chain.error : null,
    }
  } else if (base.kind === 'table') {
    left = { ...tableView(base, samples.base, on?.left ?? null, picked?.base ?? null), name: displayName(base) }
  }
  let right: TableView | null =
    rightSlot?.kind === 'table' ? { ...tableView(rightSlot, samples.right, on?.right ?? null, picked?.join ?? null), name: displayName(rightSlot) } : null
  let links: Link[] = []
  let combined: JoinView['combined'] | null = null
  let status: { text: string; tone: 'wait' | 'error' } | null = null
  // WHERE를 DB가 판정한 결과가 있으면 그것으로 그린다(행은 판정 전과 같은 방식으로 고른 것).
  const where = shape.where
  const judged = (where || shape.order) && samples.filtered.status === 'ready' ? samples.filtered.data : null
  let counts: { total: number; kept: number } | null = null
  let ordered: 'none' | 'sorted' | 'unknown' = 'none'

  if (join && left && right && ready) {
    const joinData = judged && 'matched' in judged ? judged : samples.join.status === 'ready' ? samples.join.data : null
    if (joinData) {
      const v = joinView(join.kind, joinData, left, right)
      left = { ...v.left, keyColumn: on ? v.left.columns.indexOf(on.left) : -1, pick: leftPick(v.left.columns) }
      right = { ...v.right, pick: pickFlags(v.right.columns, picked?.join ?? null) }
      links = v.links
      combined = v.combined
      if (joinData === judged) {
        counts = { total: v.total, kept: v.kept }
        ordered = v.order
      }
    } else if (samples.join.status === 'error') {
      status = { text: `조건을 확인할 수 없습니다: ${samples.join.error}`, tone: 'error' }
    } else {
      status = { text: '짝을 찾는 중', tone: 'wait' }
    }
  } else if (join && rightSlot?.kind === 'table') {
    status = join.issue
      ? { text: join.issue, tone: 'error' }
      : !chainOk
        ? { text: '앞의 JOIN 조건을 먼저 완성하면 다음 테이블을 잇습니다', tone: 'wait' }
        : { text: joinWait(join), tone: 'wait' }
  }
  const showOnHelp = !!join && join.how === 'ON' && chainOk && rightSlot?.kind === 'table' && base.kind === 'table' && !join.cond && !join.issue

  // 기준 테이블만 있을 때 WHERE: 조건에 맞지 않는 행이 기준 테이블에서 빠진다.
  // ORDER BY가 있으면 남은 행을 DB가 정한 순위대로 세운다.
  if (!join && left && judged && 'rows' in judged) {
    const keep = judged.keep ?? []
    const kept = judged.rows
      .map((cells, i) => ({ cells, keep: keep[i] !== false, rank: judged.rank ? judged.rank[i] : undefined }))
      .filter((r) => r.keep)
    const sorted = byRank(kept)
    ordered = sorted.order
    left = {
      ...left,
      columns: judged.columns,
      pick: pickFlags(judged.columns, picked?.base ?? null),
      rows: keyed(sorted.rows.map((r) => ({ cells: r.cells, tone: 'plain' as Tone })), 'r'),
      busy: false,
    }
    counts = { total: judged.rows.length, kept: kept.length }
  }

  // 무엇을 DB에 물었는지(useSamples와 같은 판단). 오류 문구를 맞게 붙인다.
  const order = shape.order
  const sentWhere = !!where && where.complete && !where.blocked && !where.unsupported && !!where.text
  // GROUP BY가 있으면 ORDER BY는 그룹 순서로 묻는다(useSamples와 같은 판단).
  const sentOrder = !!order && order.complete && !order.blocked && !order.issue && !order.unresolved && order.items.length > 0 && !shape.group && !shape.distinct && shape.limit?.syntax !== 'ROWNUM'
  const askedWhat = sentWhere && sentOrder ? 'WHERE·ORDER BY를' : sentWhere ? 'WHERE 조건을' : 'ORDER BY를'

  let whereStatus: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  let whereHelp: string | null = null
  let awaiting = false
  if (where && left) {
    if (where.blocked) {
      whereStatus = {
        text: `데이터를 바꿀 수 있는 조건(${where.blocked})은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`,
        tone: 'error',
      }
    } else if (where.unsupported) {
      whereStatus = { text: where.unsupported, tone: 'info' }
    } else if (joinPending) {
      whereStatus = { text: 'ON 조건을 먼저 완성하면 WHERE를 반영합니다', tone: 'wait' }
    } else if (!where.complete) {
      whereStatus = { text: 'WHERE 조건 입력 대기', tone: 'wait' }
      const sample = samples.base.status === 'ready' ? samples.base.data : { columns: left.columns, rows: [] }
      whereHelp = whereExample(where.baseCall ?? left.name, sample)
      awaiting = true
    } else if (samples.filtered.status === 'error') {
      whereStatus = { text: `${askedWhat} 적용하다 DB 오류가 났습니다: ${samples.filtered.error}`, tone: 'info' }
    } else if (counts) {
      const { total, kept } = counts
      const text =
        kept === total
          ? `대표 행 ${total}개가 모두 조건에 맞습니다`
          : kept === 0
            ? '대표 행 중 조건에 맞는 행이 없습니다'
            : `대표 행 ${total}개 중 ${total - kept}개가 조건에 맞지 않아 빠졌습니다`
      whereStatus = { text, tone: 'info' }
    } else {
      whereStatus = { text: '조건에 맞는 행을 고르는 중', tone: 'wait' }
      awaiting = true
    }
  }
  // GROUP BY: 대표 행을 그룹끼리 모으고(같은 색), 아래에 그룹마다 한 행. 그룹 값은 전체 데이터 기준.
  const group = shape.group
  const distinct = shape.distinct && !group
  const grouped: GroupSample | null = (group || distinct) && samples.grouped.status === 'ready' ? samples.grouped.data : null
  let groupView: { columns: string[]; rows: RowView[] } | null = null
  const rolledUp = !!group?.sets
  if (grouped) {
    const members = grouped.groups.flatMap((gr, gi) => gr.members.map((cells) => ({ cells, tone: 'plain' as Tone, group: gi })))
    if (rolledUp) {
      // 소계·총계 행에는 대표 행이 없다. 대표 행은 그대로 둔다.
    } else if (grouped.right && combined) {
      combined = { columns: [...grouped.left.columns, ...grouped.right.columns], rows: keyed(members, 'g') }
    } else if (!grouped.right && left) {
      left = { ...left, columns: grouped.left.columns, pick: pickFlags(grouped.left.columns, picked?.base ?? null), rows: keyed(members, 'g'), busy: false }
    }
    const keyNames = distinct && shape.output ? shape.output.items.map((i) => i.label) : grouped.keys
    const windowLabels = group?.windows?.map((w) => w.label) ?? []
    groupView = {
      columns: [...keyNames, ...grouped.aggregates, ...windowLabels, distinct ? '합쳐진 행' : '모인 행'],
      rows: keyed(
        grouped.groups.map((gr, gi) => {
          const rolled = gr.rolled ?? null
          const all = !!rolled && rolled.length > 0 && rolled.every(Boolean)
          const some = !!rolled && rolled.some(Boolean)
          return {
            cells: [
              ...gr.keys.map((k, i) => (rolled?.[i] ? (all ? '총계' : '소계') : k)),
              ...gr.values,
              ...windowLabels.map((_, i) => gr.windowValues?.[i] ?? null),
              `${gr.size}행 → 1행`,
            ],
            tone: (all ? 'total' : some ? 'subtotal' : gr.duplicate ? 'duplicate' : gr.cut ? 'cut' : 'plain') as Tone,
            group: rolledUp ? undefined : gi,
            dropped: gr.keep === false,
          }
        }),
        'G',
      ),
    }
  }
  // 그룹으로 모은 대표 행은 이미 WHERE를 통과한 행이다.
  if (grouped && where && where.complete && !where.blocked) {
    whereStatus = { text: 'WHERE 조건에 맞는 행만 그룹으로 모았습니다', tone: 'info' }
  }
  let groupStatus: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  let havingStatus: { text: string; tone: 'wait' | 'info' } | null = null
  if (distinct && left) {
    const out = shape.output
    if (joinPending) {
      groupStatus = { text: 'ON 조건을 먼저 완성하면 DISTINCT를 반영합니다', tone: 'wait' }
    } else if (out?.blocked) {
      groupStatus = { text: `데이터를 바꿀 수 있는 식(${out.blocked})은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
    } else if (!out || !out.complete) {
      groupStatus = { text: 'SELECT 항목 입력 대기', tone: 'wait' }
    } else if (where && (!where.complete || where.blocked)) {
      groupStatus = { text: 'WHERE를 마저 쓰면 같은 값의 행을 합칩니다', tone: 'wait' }
    } else if (samples.grouped.status === 'error') {
      groupStatus = { text: `DISTINCT 계산 오류: ${samples.grouped.error}`, tone: 'info' }
    } else if (grouped) {
      const windowed = out.items.filter((i) => /\bOVER\s*\(/i.test(i.expr)).map((i) => i.label)
      groupStatus = {
        text: windowed.length
          ? `DISTINCT: 분석 함수 값(${windowed.join(', ')})까지 모두 같은 행이 한 행으로 합쳐집니다. 중복을 뺀 결과는 전체 ${grouped.totalGroups}행입니다`
          : `DISTINCT: 같은 값의 행이 한 행으로 합쳐집니다. 중복을 뺀 결과는 전체 ${grouped.totalGroups}행입니다`,
        tone: 'info',
      }
    } else {
      groupStatus = { text: '같은 값의 행을 합치는 중', tone: 'wait' }
    }
  }
  if (group && left) {
    if (joinPending) {
      groupStatus = { text: 'ON 조건을 먼저 완성하면 GROUP BY를 반영합니다', tone: 'wait' }
    } else if (group.blocked) {
      groupStatus = {
        text: `데이터를 바꿀 수 있는 기준(${group.blocked})은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`,
        tone: 'error',
      }
    } else if (!group.complete) {
      groupStatus = { text: 'GROUP BY 기준 입력 대기', tone: 'wait' }
    } else if (where && (!where.complete || where.blocked)) {
      groupStatus = { text: 'WHERE를 마저 쓰면 그룹을 모읍니다', tone: 'wait' }
    } else if (samples.grouped.status === 'error') {
      groupStatus = { text: `GROUP BY 계산 오류: ${samples.grouped.error}`, tone: 'info' }
    } else if (grouped && group.sets) {
      const sub = grouped.groups.filter((gr) => gr.rolled?.some(Boolean)).length
      const what =
        group.sets.kind === 'ROLLUP'
          ? '앞 기준부터 차례로 하나씩 빼며 소계를 내고 마지막에 총계'
          : group.sets.kind === 'CUBE'
            ? '기준의 모든 조합마다 소계'
            : '적은 묶음마다 따로 집계'
      groupStatus = {
        text: `${group.sets.kind}: ${what}를 DB가 전체 데이터로 계산했습니다. 결과 ${grouped.totalGroups}행 중 ${grouped.groups.length}행(소계·총계 ${sub}행 포함)을 보여 줍니다`,
        tone: 'info',
      }
    } else if (grouped) {
      const size = grouped.groups[0]?.size ?? 0
      groupStatus = group.implicit
        ? group.aggregates.length === 0
          ? { text: `GROUP BY 없이 HAVING을 써서 모든 행(${size}행)이 한 그룹이 되고, HAVING이 그 그룹을 남길지 정합니다`, tone: 'info' }
          : { text: `집계 함수만 있어 모든 행(${size}행)이 한 행으로 접힙니다`, tone: 'info' }
        : {
            text: `GROUP BY: 전체 ${grouped.totalGroups}개 그룹 중 ${grouped.groups.length}개를 보여 줍니다. 그룹 결과는 전체 데이터로 계산한 값입니다`,
            tone: 'info',
          }
      if (group.having) {
        const shown = grouped.groups.length
        const dropped = grouped.groups.filter((gr) => gr.keep === false).length
        havingStatus = !group.having.complete
          ? { text: 'HAVING 조건 입력 대기', tone: 'wait' }
          : dropped > 0
            ? { text: `HAVING: 보여 준 그룹 ${shown}개 중 ${dropped}개가 빠졌습니다`, tone: 'info' }
            : { text: `HAVING: 보여 준 그룹 ${shown}개가 모두 남습니다`, tone: 'info' }
      }
    } else {
      groupStatus = { text: '같은 값끼리 모으는 중', tone: 'wait' }
    }
  }

  // 그룹 결과에 이어지는 단계: DISTINCT, 분석 함수, 행 개수 제한
  const groupSteps: string[] = []
  if (grouped && group && !group.sets) {
    if (group.windows?.length) {
      groupSteps.push(`분석 함수 ${group.windows.map((w) => w.label).join(', ')}: 그룹으로 접은 결과 행을 놓고 계산합니다(새 컬럼)`)
    }
    if (group.distinctOn?.length) {
      const dup = grouped.groups.filter((gr) => gr.duplicate).length
      const left = grouped.survivors != null ? ` 중복을 뺀 그룹은 ${grouped.survivors}개입니다` : ''
      groupSteps.push(
        dup > 0
          ? `DISTINCT: 보여 준 그룹 중 ${dup}개는 앞 그룹과 SELECT 결과가 같아 한 번만 남습니다(줄 그은 행).${left}`
          : `DISTINCT: 보여 준 그룹은 SELECT 결과가 모두 달라 그대로 남습니다.${left}`,
      )
    }
  }
  const gl = grouped ? (group?.limit ?? (distinct ? shape.limit : null)) : null
  if (grouped && gl) {
    if (!gl.complete) {
      groupSteps.push('행 개수 제한 입력 대기')
    } else {
      const head = gl.syntax === 'LIMIT' ? `LIMIT ${gl.count ?? ''}` : gl.count === null ? `OFFSET ${fmt(gl.offset)}` : `FETCH FIRST ${gl.count}${gl.percent ? ' PERCENT' : ''}${gl.ties ? ' WITH TIES' : ''}`
      const what = distinct ? '중복을 뺀 결과' : '정렬한 그룹'
      const skip = gl.offset > 0 ? `앞의 ${fmt(gl.offset)}개를 건너뛰고 ` : ''
      const keep = gl.count === null ? '나머지' : gl.percent ? `${gl.count}%` : `앞의 ${gl.count}개`
      const final = grouped.finalGroups != null ? `. 최종 ${grouped.finalGroups}행` : ''
      groupSteps.push(`${head}: ${what} 중 ${skip}${keep}만 남고 나머지는 잘립니다(빨간 점선 아래 흐린 행)${final}`)
    }
  }

  let orderStatus: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  if (order && left) {
    if (joinPending) {
      orderStatus = { text: 'ON 조건을 먼저 완성하면 ORDER BY를 반영합니다', tone: 'wait' }
    } else if (order.blocked) {
      orderStatus = {
        text: `데이터를 바꿀 수 있는 기준(${order.blocked})은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`,
        tone: 'error',
      }
    } else if (order.issue) {
      orderStatus = { text: order.issue, tone: 'error' }
    } else if (order.unresolved) {
      orderStatus = { text: `ORDER BY ${order.text}: *가 어떤 컬럼인지 몰라 순서는 최종 결과 표에서 봅니다`, tone: 'info' }
    } else if (!order.complete || order.items.length === 0) {
      orderStatus = { text: 'ORDER BY 기준 입력 대기', tone: 'wait' }
    } else if (shape.group) {
      orderStatus = grouped ? { text: `그룹을 ORDER BY ${order.text} 순서로 놓았습니다`, tone: 'info' } : null
    } else if (distinct) {
      orderStatus = !distinctOrderInSelect(shape)
        ? { text: `ORDER BY ${order.text}: SELECT에 없는 기준이라 중복을 뺀 결과의 순서는 최종 결과 표에서 봅니다`, tone: 'info' }
        : grouped ? { text: `중복을 뺀 행을 ORDER BY ${order.text} 순서로 놓았습니다`, tone: 'info' } : null
    } else if (shape.limit) {
      // ROWNUM은 정렬 전에 자르므로 그 설명은 행 개수 제한 줄에서 한다.
      orderStatus =
        samples.limited.status === 'ready' && shape.limit.syntax !== 'ROWNUM'
          ? { text: `결과를 ORDER BY ${order.text} 순서로 세운 뒤 자릅니다`, tone: 'info' }
          : null
    } else if (samples.filtered.status === 'error') {
      // WHERE와 함께 물었으면 WHERE 줄에 이미 나온다.
      orderStatus = sentWhere ? null : { text: `${askedWhat} 적용하다 DB 오류가 났습니다: ${samples.filtered.error}`, tone: 'info' }
    } else if (ordered === 'sorted') {
      orderStatus = { text: `대표 행을 ORDER BY ${order.text} 순서로 놓았습니다`, tone: 'info' }
    } else if (ordered === 'unknown') {
      orderStatus = { text: '이 기준으로는 대표 행의 순서를 정하지 못했습니다', tone: 'info' }
    } else {
      orderStatus = { text: '순서를 정하는 중', tone: 'wait' }
    }
  }

  // 계산 컬럼: 대표 행마다 DB가 계산한 SELECT 결과. 행 개수 제한이 있으면 그 결과에 함께 나온다.
  const output: OutputShape | null = shape.output
  const limit = !group && !distinct ? shape.limit : null
  let projectedView: { columns: string[]; fresh: boolean[]; rows: RowView[] } | null = null
  let projectedStatus: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  const computedItems = output ? output.items.filter((i) => i.computed) : []
  // 분석 함수: 값은 전체 결과로 DB가 계산하고, 같은 파티션끼리 같은 색으로 붙여 보여 준다.
  // 계층 쿼리: DB가 LEVEL을 붙여 실행한 결과를 단계만큼 들여 쓰고, 시작 행마다 같은 색으로 묶는다.
  let hierarchyView: { columns: string[]; rows: RowView[]; caption: string } | null = null
  let hierarchyStatus: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  const hier = shape.hierarchy
  if (hier) {
    const hl = samples.hierarchy
    if (hier.blocked) {
      hierarchyStatus = { text: `데이터를 바꿀 수 있는 조건(${hier.blocked})은 입력 중에 미리 실행하지 않습니다`, tone: 'error' }
    } else if (!hier.complete) {
      hierarchyStatus = { text: 'CONNECT BY 조건을 마저 쓰면 계층을 펼칩니다', tone: 'wait' }
    } else if (hl.status === 'error') {
      hierarchyStatus = { text: `계층 쿼리 오류: ${hl.error}`, tone: 'error' }
    } else if (hl.status === 'ready') {
      const levelAt = hl.data.columns.indexOf('SQLP_LEVEL')
      let root = -1
      const rows = hl.data.rows.map((r) => {
        const level = Number(r[levelAt]) || 1
        if (level === 1) root++
        const rest = r.filter((_, k) => k !== levelAt)
        const indent = level > 1 ? `${'\u00a0\u00a0'.repeat(level - 2)}└ ` : ''
        const cells = rest.map((v, k) => (k === 0 ? `${indent}${v === null ? 'NULL' : String(v)}` : v))
        return { cells: [level, ...cells], tone: (level === 1 ? 'match' : 'plain') as Tone, group: Math.max(root, 0) }
      })
      hierarchyView = {
        columns: ['LEVEL', ...hl.data.columns.filter((_, k) => k !== levelAt)],
        rows: keyed(rows, 'h'),
        caption: `전체 ${fmt(hl.data.total)}행${hl.data.rows.length < hl.data.total ? ` 중 앞의 ${fmt(hl.data.rows.length)}행` : ''}`,
      }
      const st = samples.hierarchyStats.status === 'ready' ? samples.hierarchyStats.data.rows[0] : null
      const [n, depth, roots] = st ? st.map((v) => Number(v)) : [hl.data.total, null, null]
      const begin = hier.start
        ? `START WITH ${hier.start}에 맞는 ${roots ?? '?'}행에서 시작해`
        : `START WITH가 없어 모든 행(${roots ?? '?'}행)이 1단계에서 시작합니다. 각 행에서`
      const tail = depth !== null ? `. 전체 ${n}행, 가장 깊은 단계 ${depth}` : ''
      hierarchyStatus = { text: `계층 쿼리: ${begin}, CONNECT BY ${hier.connect}로 아래 단계를 차례로 붙입니다${tail}`, tone: 'info' }
    } else {
      hierarchyStatus = { text: 'DB가 계층을 펼치는 중', tone: 'wait' }
    }
  }

  let windowView: { columns: string[]; fresh: boolean[]; rows: RowView[]; caption: string } | null = null
  let windowStatus: { text: string; tone: 'wait' | 'error' | 'info' } | null = null
  if (output?.window && !limit && left) {
    const wl = samples.windowed
    const win = output.window
    if (group) {
      windowStatus = null
    } else if (output.blocked) {
      windowStatus = { text: `데이터를 바꿀 수 있는 식(${output.blocked})은 입력 중에 미리 계산하지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
    } else if (output.unsupported) {
      windowStatus = { text: output.unsupported, tone: 'info' }
    } else if (wl.status === 'ready') {
      let part = -1
      let prev: string | null = null
      const rows = wl.data.rows.map((r) => {
        const id = JSON.stringify(r.partition)
        if (id !== prev) part++
        prev = id
        return { cells: r.values, tone: 'plain' as Tone, group: win.partition.length ? part : undefined }
      })
      windowView = {
        columns: output.items.map((i) => i.label),
        fresh: output.items.map((i) => i.computed),
        rows: keyed(rows, 'w'),
        caption: `전체 ${fmt(wl.data.total)}행${wl.data.rows.length < wl.data.total ? ` 중 앞의 ${fmt(wl.data.rows.length)}행` : ''}`,
      }
      windowStatus = {
        text: windowText(win, wl.data) + (distinct ? '. DISTINCT는 이 값을 계산한 다음에 중복을 뺍니다' : ''),
        tone: 'info',
      }
    } else if (wl.status === 'error') {
      windowStatus = { text: `분석 함수 계산 오류: ${wl.error}`, tone: 'info' }
    } else if (wl.status === 'loading') {
      windowStatus = { text: '전체 데이터로 분석 함수를 계산하는 중', tone: 'wait' }
    } else if (!win.complete || !output.complete) {
      windowStatus = { text: 'OVER (…) 입력 대기', tone: 'wait' }
    } else if (joinPending) {
      windowStatus = { text: 'ON 조건을 먼저 완성하면 분석 함수를 계산합니다', tone: 'wait' }
    } else if (where && (!where.complete || where.blocked || where.unsupported)) {
      windowStatus = { text: 'WHERE를 마저 쓰면 분석 함수를 계산합니다', tone: 'wait' }
    }
  }
  if (output && !output.window && computedItems.length > 0 && !group && !distinct && !limit && left) {
    const p = samples.projected
    if (output.unsupported) {
      projectedStatus = { text: output.unsupported, tone: 'info' }
    } else if (output.blocked) {
      projectedStatus = { text: `데이터를 바꿀 수 있는 식(${output.blocked})은 입력 중에 미리 계산하지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' }
    } else if (p.status === 'ready') {
      const values = 'rows' in p.data ? projectedTableRows(p.data) : projectedJoinRows(join?.kind ?? 'INNER', p.data)
      projectedView = {
        columns: output.items.map((i) => i.label),
        fresh: output.items.map((i) => i.computed),
        rows: keyed(values.map((cells) => ({ cells, tone: 'plain' as Tone })), 'p'),
      }
      projectedStatus = {
        text:
          `SELECT: 새로 계산한 컬럼 ${computedItems.length}개(${computedItems.map((i) => i.label).join(', ')})는 DB가 대표 행마다 계산한 값입니다` +
          (output.scalarSubquery ? '. 스칼라 서브쿼리는 행마다 DB가 실행해 값 하나를 돌려줍니다' : ''),
        tone: 'info',
      }
    } else if (p.status === 'error') {
      projectedStatus = { text: `SELECT 식 계산 오류: ${p.error}`, tone: 'info' }
    } else if (p.status === 'loading') {
      projectedStatus = { text: 'SELECT 결과를 계산하는 중', tone: 'wait' }
    } else if (!output.complete) {
      projectedStatus = { text: 'SELECT 항목 입력 대기', tone: 'wait' }
    } else if (joinPending) {
      projectedStatus = { text: 'ON 조건을 먼저 완성하면 SELECT 결과를 계산합니다', tone: 'wait' }
    } else if (where && (!where.complete || where.blocked || where.unsupported)) {
      projectedStatus = { text: 'WHERE를 마저 쓰면 SELECT 결과를 계산합니다', tone: 'wait' }
    }
  }

  // 행 개수 제한: 실제 결과 순서에서 잘리는 곳 근처의 행. 번호, 남는 행, 잘리는 행, 건너뛰는 행.
  let limitView: { columns: string[]; fresh: boolean[]; rows: RowView[] } | null = null
  let sortedView: { columns: string[]; fresh: boolean[]; rows: RowView[] } | null = null
  const limitLines: { text: string; tone: 'wait' | 'error' | 'info' }[] = []
  if (limit && left) {
    const l = samples.limited
    const labels = output ? output.items.map((i) => i.label) : []
    const fresh = output ? output.items.map((i) => i.computed) : []
    if (limit.issue) limitLines.push({ text: limit.issue, tone: 'info' })
    if (!limit.complete) {
      limitLines.push({ text: '행 개수 제한 입력 대기', tone: 'wait' })
    } else if (output?.blocked) {
      limitLines.push({ text: `데이터를 바꿀 수 있는 식(${output.blocked})은 입력 중에 미리 실행하지 않습니다. 실행 버튼으로 확인하세요`, tone: 'error' })
    } else if (l.status === 'ready') {
      limitView = { columns: ['#', ...labels], fresh: [false, ...fresh], rows: keyed(limitRows(l.data, labels.length), 'L') }
      limitLines.push({ text: limitText(limit, l.data), tone: 'info' })
      if (limit.syntax === 'ROWNUM' && l.data.sorted) {
        sortedView = { columns: labels, fresh, rows: keyed(l.data.sorted.map((cells) => ({ cells, tone: 'plain' as Tone })), 'S') }
      }
      if (limit.syntax === 'ROWNUM' && order) {
        limitLines.push({ text: 'ORDER BY는 ROWNUM으로 자른 뒤에 남은 행만 정렬합니다. 정렬한 다음 앞의 행을 고르려면 FETCH FIRST n ROWS ONLY를 쓰세요', tone: 'info' })
      } else if (limit.syntax !== 'ROWNUM' && !order) {
        limitLines.push({ text: 'ORDER BY가 없으면 어떤 행이 남을지는 DB가 행을 읽는 순서에 따라 달라집니다', tone: 'info' })
      }
    } else if (l.status === 'error') {
      limitLines.push({ text: `행 개수 제한 계산 오류: ${l.error}`, tone: 'info' })
    } else if (l.status === 'loading') {
      limitLines.push({ text: '남는 행을 찾는 중', tone: 'wait' })
    } else if (joinPending) {
      limitLines.push({ text: 'ON 조건을 먼저 완성하면 행 개수 제한을 반영합니다', tone: 'wait' })
    } else if (!output || !output.complete) {
      limitLines.push({ text: 'SELECT 항목 입력 대기', tone: 'wait' })
    } else if ((where && (!where.complete || where.blocked || where.unsupported)) || (order && !sentOrderReady(order))) {
      limitLines.push({ text: 'WHERE·ORDER BY를 마저 쓰면 행 개수 제한을 반영합니다', tone: 'wait' })
    }
  }

  let pickStatus: string | null = null
  if (picked && left) {
    const count = (side: Picked['base'], slot: Slot | undefined) =>
      side === 'all' ? (slot?.kind === 'table' ? slot.table.columns.length : 0) : side.length
    const n =
      count(picked.base, base) + (picked.prior ?? []).reduce((sum, side, k) => sum + count(side, prior[k]?.table), 0) + (join ? count(picked.join, rightSlot) : 0)
    pickStatus = n > 0 ? `SELECT: 고른 컬럼 ${n}개는 진하게, 나머지는 흐리게 보입니다` : 'SELECT: 테이블 컬럼을 직접 고르지 않아 모두 흐리게 보입니다'
  }

  // 조인 방식 설명, 셀프 조인, 셋 이상 이을 때. DB가 짝을 알려 준 뒤에만 말한다.
  const joinLines: string[] = []
  if (join && ready && combined) {
    if (chained) joinLines.push(`앞에서 이은 결과(${chainName})에 ${displayName(join.table)}을(를) ${joinLabel(join)}으로 잇습니다`)
    const explain = joinExplain(join, chained ? chainName : (shape.baseCall ?? displayName(base)))
    if (explain) joinLines.push(explain)
    const named = [...chainSlots, join.table].filter((sl): sl is Extract<Slot, { kind: 'table' }> => sl.kind === 'table' && !sl.subquery)
    const self = named.find((sl, k) => named.some((o, m) => m > k && o.table.name === sl.table.name))
    if (self) {
      const calls = named.filter((sl) => sl.table.name === self.table.name).map((sl) => sl.alias ?? sl.table.name)
      joinLines.push(`셀프 조인: ${self.table.name}을(를) ${calls.join(', ')}(으)로 여러 번 불러 서로 잇습니다`)
    }
  }
  // 인라인 뷰(FROM 속 서브쿼리)
  const viewLines: { text: string; tone: 'wait' | 'error' | 'info' }[] = []
  for (const sl of [...chainSlots, ...(rightSlot ? [rightSlot] : [])]) {
    const sql = sl.kind === 'derived' ? (sl.closed ? sl.sql : null) : sl.kind === 'table' ? (sl.subquery ?? null) : null
    if (!sql) continue
    const load = samples.subqueries.get(subKey(sql))
    const cte = sl.kind === 'table' || sl.kind === 'derived' ? sl.cte : undefined
    const what = cte ? `WITH ${cte}` : '인라인 뷰'
    if (load?.status === 'error') viewLines.push({ text: `${what}를 실행할 수 없습니다: ${load.error}`, tone: 'error' })
    else if (load?.status === 'ready')
      viewLines.push({
        text: cte
          ? `WITH ${cte}: WITH에 정의한 쿼리를 DB가 먼저 실행한 결과(전체 ${fmt(load.data.total)}행)를 테이블처럼 씁니다`
          : `인라인 뷰: FROM 속 서브쿼리를 DB가 먼저 실행한 결과(전체 ${fmt(load.data.total)}행)를 테이블처럼 씁니다`,
        tone: 'info',
      })
  }
  // WHERE 속 서브쿼리: 따로 실행할 수 있으면 그 결과를 보여 준다.
  const subqueryViews: { key: string; label: string; view: { columns: string[]; rows: RowView[] } }[] = []
  const subqueryLines: { text: string; tone: 'wait' | 'error' | 'info' }[] = []
  for (const [k, q] of (where?.subqueries ?? []).slice(0, 2).entries()) {
    if (q.correlated) {
      subqueryLines.push({ text: subqueryText(q, null), tone: 'info' })
      continue
    }
    const load = samples.subqueries.get(subKey(q.sql))
    if (load?.status === 'ready') {
      const d = load.data
      subqueryViews.push({
        key: `sub-${k}`,
        label: q.role === 'SCALAR' || q.role === 'OTHER' ? '서브쿼리 결과' : `${q.role} 서브쿼리 결과`,
        view: { columns: d.columns, rows: keyed(d.rows.map((cells) => ({ cells, tone: 'plain' as Tone })), `q${k}`) },
      })
      subqueryLines.push({ text: subqueryText(q, d) + (d.rows.length < d.total ? ` (앞의 ${fmt(d.rows.length)}행을 보여 줍니다)` : ''), tone: 'info' })
    } else if (load?.status === 'error') {
      subqueryLines.push({ text: `서브쿼리를 따로 실행할 수 없습니다: ${load.error}`, tone: 'info' })
    } else if (load) {
      subqueryLines.push({ text: '서브쿼리를 먼저 실행하는 중', tone: 'wait' })
    }
  }
  const derivedBox = (sl: Slot | undefined, key: string) => {
    if (sl?.kind !== 'derived') return null
    const load = sl.closed ? samples.subqueries.get(subKey(sl.sql)) : undefined
    const what = sl.cte ? `WITH ${sl.cte}` : '인라인 뷰'
    const titleText = !sl.closed ? `${what} 입력 중` : load?.status === 'error' ? `${what}를 실행할 수 없습니다` : `${what} 실행 중`
    return <SlotBox key={key} title={titleText} text={sl.alias ?? sl.cte ?? undefined} />
  }

  // 최종 결과: 문장 전체를 DB가 그대로 실행한 결과. 어떤 SELECT든 여기서 바뀌어 보인다.
  const res = samples.result
  const resultChunk = res.status === 'ready' ? (res.data.chunk ?? null) : null
  const finalView =
    res.status === 'ready'
      ? {
          columns: res.data.columns,
          rows: keyed(res.data.rows.map((cells) => ({ cells, tone: 'plain' as Tone })), 'f'),
          total: res.data.total,
          shown: res.data.rows.length,
          prefix: resultChunk
            ? (() => {
                const from = resultChunk.index * resultChunk.size + 1
                const last = from + resultChunk.size - 1
                const to = resultChunk.total === null ? last : Math.min(last, resultChunk.total)
                return `${left?.name ?? ''} ${fmt(from)}~${fmt(to)}행 구간으로 계산 · `
              })()
            : '',
        }
      : null
  const resultTimeout = res.status === 'error' && !!res.timeout
  const resultError = res.status === 'error' && !res.timeout ? res.error : null
  // 데이터를 나눠 계산하는 중: 첫 테이블 표에 구간 버튼과 안내
  const chunkInfo = samples.base.status === 'ready' ? (samples.base.data.chunk ?? null) : null
  const chunkLine = chunkInfo
    ? (() => {
        const from = chunkInfo.index * chunkInfo.size + 1
        const to = from + (samples.base.status === 'ready' ? samples.base.data.rows.length : chunkInfo.size) - 1
        const total = chunkInfo.total === null ? '전체 행 수는 세지 못했습니다' : `전체 ${chunkInfo.total.toLocaleString('ko-KR')}행`
        const name = left?.name ?? ''
        const what = resultChunk ? '위 숫자·그룹과 최종 결과는' : '위 숫자와 그룹은'
        return `전체로 계산하면 정해 둔 시간을 넘겨, ${name}를 1,000행씩 나눠 계산합니다: 지금 ${from.toLocaleString('ko-KR')}~${to.toLocaleString('ko-KR')}행 (${total}). ${what} 이 구간의 값입니다`
      })()
    : null

  const windowTable = windowView && (
    <Table
      key="window"
      view={{ columns: windowView.columns, fresh: windowView.fresh, rows: windowView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
      label="분석 함수 결과"
      placeholderRows={0}
      title={
        <span className="combined-title">
          분석 함수 결과 <span className="alias">{windowView.caption}</span>
        </span>
      }
    />
  )

  const awaitBase = awaiting && !join
  const awaitCombined = awaiting && !!join

  const linkRows = Math.max(left?.rows.length ?? 0, right?.rows.length ?? 0)
  // 셀프 조인처럼 같은 이름의 테이블이 둘이면 별칭으로 구분한다.
  const sameNames = !!left && !!right && left.name === right.name
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {base.kind === 'table' && left && (
            <Table
              key={chained ? 'chain' : `base-${left.name}`}
              view={left}
              label={chained ? `${left.name} 앞에서 이은 결과` : `${sameNames && left.alias ? `${left.name} ${left.alias}` : left.name} 대표 행`}
              title={
                chained ? (
                  <>
                    {left.name} <span className="alias">앞에서 이은 결과</span>
                  </>
                ) : chunkInfo ? (
                  <>
                    {title(left.name, left.alias)} <ChunkPager name={left.name} chunk={chunkInfo} onChunk={onChunk} />
                  </>
                ) : (
                  title(left.name, left.alias)
                )
              }
              awaiting={awaitBase}
            />
          )}
          {derivedBox(base, 'base-derived')}
          {base.kind === 'waiting' && <SlotBox key="base-wait" title="테이블 이름 입력 대기" />}
          {base.kind === 'typing' && <SlotBox key="base-typing" title="테이블 이름 입력 중" text={base.text} />}
          {base.kind === 'unknown' && <SlotBox key="base-unknown" title="테이블 목록에 없는 이름" text={base.text} />}

          {join && links.length > 0 && <Links key="links" links={links} rows={linkRows} />}
          {join && links.length === 0 && <div key="gap" className="live-gap" />}

          {join && rightSlot?.kind === 'waiting' && <SlotBox key="join-wait" title="조인할 테이블 입력 대기" />}
          {join && rightSlot?.kind === 'typing' && <SlotBox key="join-typing" title="조인할 테이블 이름 입력 중" text={rightSlot.text} />}
          {join && rightSlot?.kind === 'unknown' && <SlotBox key="join-unknown" title="테이블 목록에 없는 이름" text={rightSlot.text} />}
          {join && derivedBox(rightSlot, 'join-derived')}
          {join && right && (
            <Table
              key={`join-${right.name}`}
              view={right}
              label={`${sameNames && right.alias ? `${right.name} ${right.alias}` : right.name} 대표 행`}
              title={title(right.name, right.alias)}
            />
          )}

          {join && combined && (
            <Table
              key="combined"
              view={{
                columns: combined.columns,
                rows: combined.rows,
                keyColumn: -1,
                busy: false,
                error: null,
                pick:
                  left?.pick || right?.pick
                    ? [
                        ...(left?.pick ?? Array<boolean>(left?.columns.length ?? 0).fill(true)),
                        ...(right?.pick ?? Array<boolean>(right?.columns.length ?? 0).fill(true)),
                      ]
                    : null,
              }}
              label={`합쳐진 테이블 ${joinLabel(join)} 결과`}
              awaiting={awaitCombined}
              title={
                <span className="combined-title">
                  합쳐진 테이블 <span className="alias">{joinLabel(join)} 결과 일부</span>
                </span>
              }
            />
          )}
          {subqueryViews.map((q) => (
            <Table
              key={q.key}
              view={{ columns: q.view.columns, rows: q.view.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label={q.label}
              placeholderRows={0}
              title={
                <span className="combined-title">
                  {q.label} <span className="alias">DB가 먼저 실행</span>
                </span>
              }
            />
          ))}
          {/* DISTINCT와 함께 쓴 분석 함수는 중복을 빼기 전에 계산하므로 그 표가 먼저 */}
          {distinct && windowTable}
          {groupView && (
            <Table
              key={distinct ? 'distinct' : 'grouped'}
              view={{ columns: groupView.columns, rows: groupView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label={distinct ? '중복 제거 결과' : '그룹 결과'}
              placeholderRows={0}
              title={
                <span className="combined-title">
                  {distinct ? '중복 제거 결과' : '그룹 결과'} <span className="alias">{distinct ? '같은 값은 한 행으로' : '그룹마다 한 행'}</span>
                </span>
              }
            />
          )}
          {hierarchyView && (
            <Table
              key="hierarchy"
              view={{ columns: hierarchyView.columns, rows: hierarchyView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label="계층 결과"
              placeholderRows={0}
              title={
                <span className="combined-title">
                  계층 결과 <span className="alias">{hierarchyView.caption}</span>
                </span>
              }
            />
          )}
          {!distinct && windowTable}
          {projectedView && (
            <Table
              key="projected"
              view={{ columns: projectedView.columns, fresh: projectedView.fresh, rows: projectedView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label="SELECT 결과"
              placeholderRows={0}
              title={
                <span className="combined-title">
                  SELECT 결과 <span className="alias">대표 행으로 계산</span>
                </span>
              }
            />
          )}
          {limitView && (
            <Table
              key="limited"
              view={{ columns: limitView.columns, fresh: limitView.fresh, rows: limitView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label="행 개수 제한 결과"
              placeholderRows={0}
              title={
                <span className="combined-title">
                  결과 <span className="alias">{limit?.syntax === 'ROWNUM' ? 'ROWNUM으로 자른 행(정렬 전)' : '실제 순서에서 자르는 곳'}</span>
                </span>
              }
            />
          )}
          {sortedView && (
            <Table
              key="limit-sorted"
              view={{ columns: sortedView.columns, fresh: sortedView.fresh, rows: sortedView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label="ROWNUM 뒤 ORDER BY 결과"
              placeholderRows={0}
              title={
                <span className="combined-title">
                  정렬한 결과 <span className="alias">ROWNUM 뒤 ORDER BY</span>
                </span>
              }
            />
          )}
          {finalView && (
            <Table
              key="final"
              view={{ columns: finalView.columns, rows: finalView.rows, keyColumn: -1, busy: false, error: null, pick: null }}
              label="최종 결과"
              placeholderRows={0}
              scrollTall
              title={
                <span className="combined-title">
                  최종 결과 <ResultCaption total={finalView.total} shown={finalView.shown} prefix={finalView.prefix} />
                </span>
              }
            />
          )}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        {resultError && <p className="live-error">SQL 오류: {resultError}</p>}
        {chunkLine && <p className="live-info">{chunkLine}</p>}
        {resultTimeout && (
          <p className="live-info">
            최종 결과: {chunkInfo ? '이 구간으로도' : '전체 데이터로는'} 정해 둔 시간 안에 끝나지 않아 여기서는 보여 주지 않습니다. 실행 버튼으로 결과 칸에서 확인하세요
          </p>
        )}
        {status && <p className={status.tone === 'error' ? 'live-error' : 'live-wait'}>{status.text}</p>}
        {joinLines.map((text) => (
          <p key={text} className="live-info">
            {text}
          </p>
        ))}
        {viewLines.map((line) => (
          <p key={line.text} className={line.tone === 'error' ? 'live-error' : 'live-info'}>
            {line.text}
          </p>
        ))}
        {showOnHelp && (
          <p className="live-help">
            두 테이블에서 같은 값을 가진 컬럼끼리 =로 이어 주세요. 예: <code>{onExample ?? 'ON 기준.컬럼 = 조인.컬럼'}</code>
          </p>
        )}
        {whereStatus && (
          <p className={whereStatus.tone === 'error' ? 'live-error' : whereStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {whereStatus.text}
          </p>
        )}
        {whereHelp && (
          <p className="live-help">
            조건에 맞는 행만 남습니다. 예: <code>{whereHelp}</code>
          </p>
        )}
        {subqueryLines.map((line) => (
          <p key={line.text} className={line.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {line.text}
          </p>
        ))}
        {orderStatus && (
          <p className={orderStatus.tone === 'error' ? 'live-error' : orderStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {orderStatus.text}
          </p>
        )}
        {groupStatus && (
          <p className={groupStatus.tone === 'error' ? 'live-error' : groupStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {groupStatus.text}
          </p>
        )}
        {havingStatus && <p className={havingStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>{havingStatus.text}</p>}
        {groupSteps.map((t) => (
          <p key={t} className={t.endsWith('입력 대기') ? 'live-wait' : 'live-info'}>
            {t}
          </p>
        ))}
        {hierarchyStatus && (
          <p className={hierarchyStatus.tone === 'error' ? 'live-error' : hierarchyStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>{hierarchyStatus.text}</p>
        )}
        {windowStatus && <p className={windowStatus.tone === 'error' ? 'live-error' : windowStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>{windowStatus.text}</p>}
        {projectedStatus && (
          <p className={projectedStatus.tone === 'error' ? 'live-error' : projectedStatus.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {projectedStatus.text}
          </p>
        )}
        {limitLines.map((line) => (
          <p key={line.text} className={line.tone === 'error' ? 'live-error' : line.tone === 'wait' ? 'live-wait' : 'live-info'}>
            {line.text}
          </p>
        ))}
        {pickStatus && <p className="live-info">{pickStatus}</p>}
        {shape.pivot && <p className="live-info">{pivotText(shape.pivot)}</p>}
        {shape.note && <p className="live-note">{shape.note}</p>}
      </div>
    </>
  )
}
