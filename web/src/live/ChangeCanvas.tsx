import { AnimatePresence, MotionConfig, motion, type Transition } from 'motion/react'
import type { CellValue, JoinSample, TableSample } from '../api'
import type { JoinKind, QueryShape, Slot } from './queryShape'
import type { Load, Samples } from './useSamples'
import './ChangeCanvas.css'

/** 행 높이를 고정해 연결선 좌표를 계산으로 정한다. CSS와 같은 값. */
const NAME_H = 26
const ROW_H = 26
const LINK_W = 56

type Tone = 'plain' | 'match' | 'lonely' | 'dim' | 'null'
type RowView = { key: string; cells: CellValue[]; tone: Tone }
type TableView = {
  name: string
  alias: string | null
  columns: string[]
  rows: RowView[]
  /** 짝을 이루는 컬럼 위치(강조용) */
  keyColumn: number
  busy: boolean
  error: string | null
}
type Link = { from: number; to: number; kind: 'match' | 'null' }

/**
 * 쫀득한 스프링: 목표를 살짝 지나쳤다 돌아온다(감쇠비 약 0.55).
 * 행이 많은 테이블은 질량을 키워 더 묵직하게 움직인다.
 */
const spring = (rows = 0): Transition => ({ type: 'spring', stiffness: 420, damping: 22, mass: 1 + Math.min(rows, 8) * 0.12 })

const show = (v: CellValue) => (v === null ? 'NULL' : String(v))
const nulls = (n: number): CellValue[] => Array.from({ length: n }, () => null)

/** 같은 값의 행이 여러 번 나와도 키가 겹치지 않게 순번을 붙인다. */
function keyed(rows: { cells: CellValue[]; tone: Tone }[], prefix: string): RowView[] {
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

function tableView(slot: Extract<Slot, { kind: 'table' }>, load: Load<TableSample>, keyName: string | null): TableView {
  const columns = load.status === 'ready' ? load.data.columns : slot.table.columns.map((c) => c.name)
  return {
    name: slot.table.name,
    alias: slot.alias,
    columns,
    rows: sampleRows(load),
    keyColumn: keyName ? columns.indexOf(keyName) : -1,
    busy: load.status === 'loading',
    error: load.status === 'error' ? load.error : null,
  }
}

type JoinView = { left: TableView; right: TableView; links: Link[]; combined: { columns: string[]; rows: RowView[] } }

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
  const combined: { cells: CellValue[]; tone: Tone }[] = []

  for (const pair of data.matched) {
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
    links.push({ from: leftIndex.get(lk)!, to: rightIndex.get(rk)!, kind: 'match' })
    combined.push({ cells: [...pair.left, ...pair.right], tone: 'plain' })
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
    for (const i of lonelyLeft) {
      links.push({ from: i, to: nullRow, kind: 'null' })
      combined.push({ cells: [...leftRows[i].cells, ...nulls(data.right.columns.length)], tone: 'lonely' })
    }
  }
  if (keepRight && lonelyRight.length > 0) {
    const nullRow = leftRows.length
    leftRows.push({ cells: nulls(data.left.columns.length), tone: 'null' })
    for (const j of lonelyRight) {
      links.push({ from: nullRow, to: j, kind: 'null' })
      combined.push({ cells: [...nulls(data.left.columns.length), ...rightRows[j].cells], tone: 'lonely' })
    }
  }
  return {
    left: { ...base, columns: data.left.columns, rows: keyed(leftRows, 'r'), busy: false, error: null },
    right: { ...right, columns: data.right.columns, rows: keyed(rightRows, 'r'), busy: false, error: null },
    links,
    combined: { columns: [...data.left.columns, ...data.right.columns], rows: keyed(combined, 'c') },
  }
}

function Table({ view, label, title, placeholderRows = 3 }: { view: Omit<TableView, 'name' | 'alias'>; label: string; title: React.ReactNode; placeholderRows?: number }) {
  const skeleton = view.busy && view.rows.length === 0
  return (
    <motion.div
      className="live-table"
      layout
      initial={{ opacity: 0, x: -28, scale: 0.92 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={spring(view.rows.length)}
    >
      <div className="live-table-name">{title}</div>
      <table aria-label={label} aria-busy={view.busy}>
        <thead>
          <tr>
            {view.columns.map((c, i) => (
              <th key={`${c}-${i}`} scope="col" title={c}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <AnimatePresence initial={false}>
            {view.rows.map((r) => (
              <motion.tr
                key={r.key}
                layout="position"
                className={`tone-${r.tone}`}
                initial={r.tone === 'null' ? { opacity: 0, scaleY: 0.3 } : { opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0, scaleY: 1 }}
                exit={{ opacity: 0, x: 16, transition: { duration: 0.12 } }}
                transition={spring(view.rows.length)}
              >
                {r.cells.map((v, i) => (
                  <td key={i} className={[v === null ? 'null' : '', i === view.keyColumn ? 'key' : ''].join(' ').trim() || undefined} title={show(v)}>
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
      {view.error && <p className="live-error">대표 행을 가져오지 못했습니다: {view.error}</p>}
    </motion.div>
  )
}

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
            d={`M2 ${y1} C${mid} ${y1} ${mid} ${y2} ${LINK_W - 2} ${y2}`}
            className={l.kind === 'match' ? 'link-match' : 'link-null'}
            // 실선은 그려 나가고, 점선은 왼쪽에서 고무줄처럼 늘어난다.
            // pathLength 애니메이션은 경로 길이를 1로 바꿔 점선 간격(3 5)을 없애므로 점선에는 쓰지 않는다.
            style={l.kind === 'null' ? { originX: 0, transformBox: 'fill-box' } : undefined}
            initial={l.kind === 'match' ? { pathLength: 0, opacity: 0 } : { scaleX: 0, opacity: 0 }}
            animate={l.kind === 'match' ? { pathLength: 1, opacity: 1 } : { scaleX: 1, opacity: 1 }}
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
}

/** 입력에 따라 바로 변하는 캔버스. 구조는 즉시, 값은 대표 행이 오면 채운다. */
export default function ChangeCanvas({ shape, samples, connected, tablesLoading = false, onExample = null }: Props) {
  return (
    <MotionConfig reducedMotion="user">
      <div className="live-canvas">
        {!connected ? (
          <Hint>데이터베이스에 연결하면 입력하는 대로 테이블이 여기서 바뀝니다</Hint>
        ) : tablesLoading ? (
          <Hint>테이블 목록을 불러오는 중입니다</Hint>
        ) : (
          body(shape, samples, onExample)
        )}
      </div>
    </MotionConfig>
  )
}

function body(shape: QueryShape, samples: Samples, onExample: string | null) {
  if (shape.state === 'empty') return <Hint>FROM 뒤에 테이블 이름을 쓰면 여기에 나타납니다</Hint>
  if (shape.state === 'other') {
    return <Hint>{shape.keyword} 문장은 실행 버튼을 눌러야 반영됩니다. 입력 중에는 SELECT만 미리 보여 줍니다</Hint>
  }
  const join = shape.join
  const on = join?.on ?? null
  const base = shape.base
  const rightSlot = join?.table

  let left: TableView | null = base.kind === 'table' ? tableView(base, samples.base, on?.left ?? null) : null
  let right: TableView | null = rightSlot?.kind === 'table' ? tableView(rightSlot, samples.right, on?.right ?? null) : null
  let links: Link[] = []
  let combined: JoinView['combined'] | null = null
  let status: { text: string; tone: 'wait' | 'error' } | null = null

  if (join && left && right && on) {
    if (samples.join.status === 'ready') {
      const v = joinView(join.kind, samples.join.data, left, right)
      left = v.left
      right = v.right
      links = v.links
      combined = v.combined
    } else if (samples.join.status === 'error') {
      status = { text: `조건을 확인할 수 없습니다: ${samples.join.error}`, tone: 'error' }
    } else {
      status = { text: '짝을 찾는 중', tone: 'wait' }
    }
  } else if (join && rightSlot?.kind === 'table') {
    status = join.issue ? { text: join.issue, tone: 'error' } : { text: 'ON 조건 입력 대기', tone: 'wait' }
  }
  const showOnHelp = !!join && rightSlot?.kind === 'table' && base.kind === 'table' && !on && !join.issue

  const linkRows = Math.max(left?.rows.length ?? 0, right?.rows.length ?? 0)
  return (
    <>
      <div className="live-stage">
        <AnimatePresence mode="popLayout">
          {base.kind === 'table' && left && (
            <Table key={`base-${left.name}`} view={left} label={`${left.name} 대표 행`} title={title(left.name, left.alias)} />
          )}
          {base.kind === 'waiting' && <SlotBox key="base-wait" title="테이블 이름 입력 대기" />}
          {base.kind === 'typing' && <SlotBox key="base-typing" title="테이블 이름 입력 중" text={base.text} />}
          {base.kind === 'unknown' && <SlotBox key="base-unknown" title="테이블 목록에 없는 이름" text={base.text} />}

          {join && links.length > 0 && <Links key="links" links={links} rows={linkRows} />}
          {join && links.length === 0 && <div key="gap" className="live-gap" />}

          {join && rightSlot?.kind === 'waiting' && <SlotBox key="join-wait" title="조인할 테이블 입력 대기" />}
          {join && rightSlot?.kind === 'typing' && <SlotBox key="join-typing" title="조인할 테이블 이름 입력 중" text={rightSlot.text} />}
          {join && rightSlot?.kind === 'unknown' && <SlotBox key="join-unknown" title="테이블 목록에 없는 이름" text={rightSlot.text} />}
          {join && right && (
            <Table key={`join-${right.name}`} view={right} label={`${right.name} 대표 행`} title={title(right.name, right.alias)} />
          )}

          {join && combined && (
            <Table
              key="combined"
              view={{ columns: combined.columns, rows: combined.rows, keyColumn: -1, busy: false, error: null }}
              label={`합쳐진 테이블 ${join.kind} JOIN 결과`}
              title={
                <span className="combined-title">
                  합쳐진 테이블 <span className="alias">{join.kind} JOIN 결과 일부</span>
                </span>
              }
            />
          )}
        </AnimatePresence>
      </div>
      <div className="live-status" aria-live="polite">
        {status && <p className={status.tone === 'error' ? 'live-error' : 'live-wait'}>{status.text}</p>}
        {showOnHelp && (
          <p className="live-help">
            두 테이블에서 같은 값을 가진 컬럼끼리 =로 이어 주세요. 예: <code>{onExample ?? 'ON 기준.컬럼 = 조인.컬럼'}</code>
          </p>
        )}
        {shape.note && <p className="live-note">{shape.note}</p>}
      </div>
    </>
  )
}
