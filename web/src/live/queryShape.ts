import { PLSQL, sql } from '@codemirror/lang-sql'
import type { SyntaxNode } from '@lezer/common'
import type { TableInfo } from '../api'

/** 캔버스에 놓일 테이블 자리 하나. */
export type Slot =
  | { kind: 'table'; table: TableInfo; alias: string | null }
  /** 이름을 치는 중(어떤 테이블 이름의 앞부분) */
  | { kind: 'typing'; text: string }
  /** 테이블 목록에 없는 이름(dual 같은 시스템 테이블 포함). 미리 볼 수 없다. */
  | { kind: 'unknown'; text: string }
  /** 키워드는 썼고 테이블 이름을 기다리는 중 */
  | { kind: 'waiting' }
  /** 시각화하지 않는 형태(서브쿼리 등). note에 이유가 있다. */
  | { kind: 'none' }

export type JoinKind = 'LEFT' | 'INNER' | 'RIGHT' | 'FULL'

export type JoinShape = {
  kind: JoinKind
  table: Slot
  /** left는 기준 테이블 컬럼, right는 조인 테이블 컬럼(둘 다 실제 이름). 완성 전에는 null. */
  on: { left: string; right: string } | null
  /** 조건을 다 쓴 것 같은데 이름이 맞지 않을 때 그 이유. 아직 쓰는 중이면 null. */
  issue: string | null
}

/** WHERE 절. text는 쓴 그대로의 조건, baseCall/joinCall은 조건에서 테이블을 부르는 이름(별칭 또는 쓴 테이블 이름). */
export type WhereShape = {
  text: string
  /** 쓰다 만 상태가 아닌 것 같으면 true. true일 때만 DB에 판정을 묻는다. */
  complete: boolean
  /** 입력 중에 미리 실행하지 않는 조건이면 걸린 단어 */
  blocked: string | null
  /** 아직 미리 보여 주지 않는 모양이면 그 이유(이때는 DB에 묻지 않는다) */
  unsupported: string | null
  baseCall: string | null
  joinCall: string | null
}

/** SELECT에서 고른 컬럼. 'all'은 전부. null이면 아직 고르지 않음(전부 보통으로 보인다). */
export type Picked = { base: 'all' | string[]; join: 'all' | string[] }

export type OrderItem = { expr: string; dir: 'ASC' | 'DESC' | null; nulls: 'FIRST' | 'LAST' | null }

/** ORDER BY 절. call/joinCall은 기준에서 테이블을 부르는 이름. */
export type OrderShape = {
  text: string
  items: OrderItem[]
  complete: boolean
  blocked: string | null
  /** 위치 번호가 맞지 않는 등, 다 쓴 것 같지만 쓸 수 없는 이유 */
  issue: string | null
  call: string | null
  joinCall: string | null
}

/** GROUP BY(또는 GROUP BY 없이 집계만 쓴 경우 implicit). aggregates는 SELECT의 집계 식. */
export type GroupShape = {
  keys: string[]
  aggregates: string[]
  having: { text: string; complete: boolean; blocked: string | null } | null
  complete: boolean
  blocked: string | null
  implicit: boolean
  call: string | null
  joinCall: string | null
}

/**
 * INSERT·UPDATE·DELETE. 입력 중에는 실행하지 않고 바뀔 행만 미리 본다.
 * call은 조건·식에서 테이블을 부르는 이름, columns는 INSERT의 컬럼 목록(쓴 그대로),
 * values는 VALUES의 행마다 식, select는 INSERT … SELECT의 SELECT.
 */
export type DmlShape = {
  state: 'dml'
  kind: 'INSERT' | 'UPDATE' | 'DELETE'
  table: Slot
  call: string | null
  where: { text: string; complete: boolean; blocked: string | null } | null
  sets: { column: string; expr: string }[]
  columns: string[]
  values: string[][]
  select: string | null
  complete: boolean
  blocked: string | null
}

/** SELECT 결과 컬럼 하나. expr는 DB에 보낼 식(*는 컬럼으로 펼친 것), label은 결과에서의 이름. */
export type OutputItem = { expr: string; label: string; computed: boolean }

/** SELECT 목록. unsupported: 대표 행으로는 바르게 계산할 수 없는 컬럼이 있으면 그 이유. */
export type OutputShape = {
  items: OutputItem[]
  complete: boolean
  blocked: string | null
  unsupported: string | null
  /** 식에서 테이블을 부르는 이름(별칭 또는 쓴 테이블 이름) */
  call: string | null
  joinCall: string | null
}

/**
 * 행 개수 제한. count가 null이면 OFFSET만 쓴 것(뒤는 모두 남는다).
 * ROWNUM은 ORDER BY보다 먼저 적용된다. issue는 쓴 대로 실행하면 놀랄 만한 점.
 */
export type LimitShape = {
  count: number | null
  offset: number
  syntax: 'FETCH' | 'LIMIT' | 'ROWNUM'
  complete: boolean
  issue: string | null
}

export type QueryShape =
  | { state: 'empty' }
  | DmlShape
  | { state: 'other'; keyword: string }
  | {
      state: 'select'
      base: Slot
      join: JoinShape | null
      where: WhereShape | null
      order: OrderShape | null
      picked: Picked | null
      group: GroupShape | null
      output: OutputShape | null
      distinct: boolean
      limit: LimitShape | null
      note: string | null
    }

const parser = sql({ dialect: PLSQL }).language.parser

type NamePart = { text: string; quoted: boolean }
/** 유니언의 각 종류에서 따로 필드를 뺀다(그냥 Omit은 종류별 필드를 잃는다). */
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type Span = { from: number; to: number }
type Tok = Span &
  (
    | { type: 'name'; parts: NamePart[]; open: boolean }
    | { type: 'parens'; closed: boolean }
    | { type: 'op'; text: string }
    | { type: 'punct'; text: string }
    | { type: 'literal'; text: string }
  )

/** 다른 문맥에서 이름이 아니라 키워드로 보는 단어들. */
const RESERVED = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'HAVING', 'ORDER', 'UNION', 'MINUS', 'INTERSECT', 'EXCEPT',
  'LEFT', 'RIGHT', 'FULL', 'INNER', 'OUTER', 'CROSS', 'NATURAL', 'JOIN', 'ON', 'USING', 'AS', 'AND', 'OR',
  'NOT', 'FETCH', 'LIMIT', 'OFFSET', 'CONNECT', 'START', 'WITH', 'DISTINCT', 'WINDOW', 'QUALIFY', 'FOR',
  'SET', 'VALUES', 'INTO', 'RETURNING',
])

/** 행 집합을 바꾸는 절. 아직 시각화하지 않으므로 안내한다. */
const ROW_CLAUSES: Record<string, string> = {
  GROUP: 'GROUP BY',
  HAVING: 'HAVING',
  CONNECT: 'CONNECT BY',
  START: 'START WITH',
  UNION: 'UNION',
  MINUS: 'MINUS',
  INTERSECT: 'INTERSECT',
  EXCEPT: 'EXCEPT',
  FETCH: 'FETCH',
  LIMIT: 'LIMIT',
  DISTINCT: 'DISTINCT',
}

const later = (what: string) => `${what} 부분은 아직 시각화하지 않습니다`

/** 이 단어가 나오면 앞 절(ON, WHERE)이 끝난다. */
const CLAUSE_END = new Set([...Object.keys(ROW_CLAUSES), 'WHERE', 'ORDER', 'OFFSET', 'WINDOW', 'QUALIFY', 'FOR'])

/** 조건이 이 단어로 끝나면 아직 쓰는 중이다. */
const INCOMPLETE_END = new Set(['AND', 'OR', 'NOT', 'IS', 'IN', 'LIKE', 'BETWEEN', 'ESCAPE', 'EXISTS', 'ANY', 'ALL', 'SOME', 'WHERE'])

/** 입력 중 미리 실행하지 않는 단어(서버 WhereGuard와 같은 목록). */
const FORBIDDEN = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'DROP', 'CREATE', 'ALTER', 'TRUNCATE', 'GRANT', 'REVOKE',
  'COMMIT', 'ROLLBACK', 'EXECUTE', 'CALL', 'NEXTVAL', 'CSVWRITE', 'FILE_WRITE', 'LINK_SCHEMA',
  'CANCEL_SESSION', 'ABORT_SESSION',
])

/** 문자열('…')과 따옴표 이름("…")은 남기고 주석만 지운다. */
export function stripComments(sql: string): string {
  let out = ''
  let i = 0
  while (i < sql.length) {
    const c = sql[i]
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < sql.length) {
        if (sql[j] === c) {
          if (sql[j + 1] === c) {
            j += 2
            continue
          }
          break
        }
        j++
      }
      out += sql.slice(i, j + 1)
      i = j + 1
    } else if (c === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i)
      i = nl < 0 ? sql.length : nl
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? sql.length : end + 2
      out += ' '
    } else {
      out += c
      i++
    }
  }
  return out
}

/** 데이터를 바꿀 수 있는 단어가 있으면 그 단어. 문자열·따옴표 이름 속 글자는 보지 않는다. */
function blockedWord(condition: string): string | null {
  const code = stripComments(condition).replace(/'(?:[^']|'')*'?|"(?:[^"]|"")*"?/g, ' ')
  const words = code.match(/[\p{L}_][\p{L}\p{N}_$#]*/gu) ?? []
  for (let k = 0; k < words.length; k++) {
    const w = words[k].toUpperCase()
    if (FORBIDDEN.has(w) || w.startsWith('DBMS_') || w.startsWith('UTL_')) return w
    if (w === 'FOR' && words[k - 1]?.toUpperCase() === 'VALUE' && words[k - 2]?.toUpperCase() === 'NEXT') return 'NEXT VALUE FOR'
  }
  return null
}

const plainWord = (t: Tok | undefined) =>
  t && t.type === 'name' && t.parts.length === 1 && !t.parts[0].quoted ? t.parts[0].text.toUpperCase() : null

/** 쓰다 만 조건이 아닌 것 같은지. 아니라고 보면 DB에 묻지 않는다. */
function looksComplete(ct: Tok[]): boolean {
  if (ct.length === 0) return false
  if (ct.some((t) => t.type === 'parens' && !t.closed)) return false
  const last = ct[ct.length - 1]
  if (last.type === 'op') return false
  if (last.type === 'punct' && (last.text === ',' || last.text === '.')) return false
  if (last.type === 'name' && last.open) return false
  if (last.type === 'literal' && last.text.startsWith("'") && (last.text.length < 2 || !last.text.endsWith("'"))) return false
  const lastWord = plainWord(last)
  if (lastWord && INCOMPLETE_END.has(lastWord)) return false
  const between = ct.findIndex((t) => plainWord(t) === 'BETWEEN')
  if (between >= 0 && !ct.slice(between + 1).some((t) => plainWord(t) === 'AND')) return false
  return true
}

function statementAt(doc: string, cursor: number): SyntaxNode | null {
  const statements: SyntaxNode[] = []
  for (let n = parser.parse(doc).topNode.firstChild; n; n = n.nextSibling) {
    if (n.name === 'Statement') statements.push(n)
  }
  if (statements.length === 0) return null
  const inside = statements.find((s) => s.from <= cursor && cursor <= s.to)
  if (inside) return inside
  const before = statements.filter((s) => s.to <= cursor)
  return before.length > 0 ? before[before.length - 1] : statements[0]
}

/** 문장의 토큰. 괄호는 통째로 하나, 점으로 이은 이름은 하나로 합친다. 주석은 뺀다. */
function tokens(doc: string, statement: SyntaxNode): Tok[] {
  type Raw = ({ kind: 'part'; part: NamePart } | { kind: 'dot' } | { kind: 'tok'; tok: Tok }) & Span
  const raw: Raw[] = []
  const leaf = (n: SyntaxNode) => {
    const text = doc.slice(n.from, n.to)
    // 쓰다 만 곳에 분석기가 넣는 빈 오류 표시(⚠)는 건너뛴다.
    if (n.type.isError || text.trim() === '') return
    const at = { from: n.from, to: n.to }
    const push = (r: OmitEach<Raw, 'from' | 'to'>) => raw.push({ ...r, ...at } as Raw)
    const tok = (t: OmitEach<Tok, 'from' | 'to'>) => push({ kind: 'tok', tok: { ...t, ...at } as Tok })
    switch (n.name) {
      case 'LineComment':
      case 'BlockComment':
        return
      case 'Parens':
        tok({ type: 'parens', closed: n.lastChild?.name === ')' })
        return
      case '.':
        push({ kind: 'dot' })
        return
      case 'String':
        if (text.startsWith('"')) {
          push({ kind: 'part', part: { text: text.slice(1, text.endsWith('"') && text.length > 1 ? -1 : undefined).replace(/""/g, '"'), quoted: true } })
        } else {
          tok({ type: 'literal', text })
        }
        return
      case 'QuotedIdentifier':
        push({ kind: 'part', part: { text: text.slice(1, -1), quoted: true } })
        return
      case 'Number':
        tok({ type: 'literal', text })
        return
      case 'Operator':
        tok({ type: 'op', text })
        return
      case 'Punctuation':
      case ';':
      case '(':
      case ')':
        tok({ type: 'punct', text })
        return
      default:
        if (/^[\p{L}_$#@][\p{L}\p{N}_$#@]*$/u.test(text)) push({ kind: 'part', part: { text, quoted: false } })
        else tok({ type: 'op', text })
    }
  }
  for (let n = statement.firstChild; n; n = n.nextSibling) {
    if (n.name === 'CompositeIdentifier') {
      for (let c = n.firstChild; c; c = c.nextSibling) leaf(c)
    } else {
      leaf(n)
    }
  }
  const out: Tok[] = []
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i]
    if (r.kind === 'tok') {
      out.push(r.tok)
      continue
    }
    if (r.kind === 'dot') {
      out.push({ type: 'punct', text: '.', from: r.from, to: r.to })
      continue
    }
    const parts = [r.part]
    const from = r.from
    let to = r.to
    let open = false
    while (raw[i + 1]?.kind === 'dot') {
      const next = raw[i + 2]
      if (next?.kind === 'part') {
        parts.push(next.part)
        to = next.to
        i += 2
      } else {
        open = true
        to = raw[i + 1].to
        i += 1
        break
      }
    }
    out.push({ type: 'name', parts, open, from, to })
  }
  return out
}

/** 키워드로 쓰인 단어면 대문자 단어를, 아니면 null. */
function word(t: Tok | undefined): string | null {
  if (!t || t.type !== 'name' || t.parts.length !== 1 || t.parts[0].quoted) return null
  const up = t.parts[0].text.toUpperCase()
  return RESERVED.has(up) ? up : null
}

const isName = (t: Tok | undefined): t is Extract<Tok, { type: 'name' }> => !!t && t.type === 'name' && word(t) === null

function sameName(part: NamePart, actual: string): boolean {
  return part.quoted ? part.text === actual : part.text.toUpperCase() === actual.toUpperCase()
}

function findByName<T extends { name: string }>(items: T[], part: NamePart): T | null {
  return items.find((i) => i.name === part.text) ?? (part.quoted ? null : items.find((i) => sameName(part, i.name)) ?? null)
}

type JoinStart = { kind: JoinKind | 'CROSS' | 'NATURAL'; next: number }

/** i 위치에서 조인 키워드를 읽는다. JOIN까지 쓰지 않았으면 null. */
function readJoinStart(ts: Tok[], i: number): JoinStart | null {
  let j = i
  let kind: JoinStart['kind'] = 'INNER'
  const w = word(ts[j])
  if (w === 'NATURAL') {
    kind = 'NATURAL'
    j++
    if (['LEFT', 'RIGHT', 'FULL', 'INNER'].includes(word(ts[j]) ?? '')) j++
    if (word(ts[j]) === 'OUTER') j++
  } else if (w === 'LEFT' || w === 'RIGHT' || w === 'FULL') {
    kind = w
    j++
    if (word(ts[j]) === 'OUTER') j++
  } else if (w === 'INNER') {
    j++
  } else if (w === 'CROSS') {
    kind = 'CROSS'
    j++
  } else if (w !== 'JOIN') {
    return null
  }
  return word(ts[j]) === 'JOIN' ? { kind, next: j + 1 } : null
}

const isJoinWord = (t: Tok | undefined) => ['JOIN', 'LEFT', 'RIGHT', 'FULL', 'INNER', 'CROSS', 'NATURAL'].includes(word(t) ?? '')

/** FROM/JOIN 뒤 테이블 자리와 별칭을 읽는다. */
const written = (p: NamePart) => (p.quoted ? `"${p.text.replace(/"/g, '""')}"` : p.text)

function readTable(ts: Tok[], i: number, tables: TableInfo[]): { slot: Slot; next: number; note: string | null; call: string | null } {
  const t = ts[i]
  if (t?.type === 'parens') {
    let next = i + 1
    if (word(ts[next]) === 'AS') next++
    if (isName(ts[next])) next++
    return { slot: { kind: 'none' }, next, note: later('서브쿼리'), call: null }
  }
  if (!isName(t) || t.open) {
    return { slot: t && isName(t) ? { kind: 'typing', text: t.parts.map((p) => p.text).join('.') } : { kind: 'waiting' }, next: isName(t) ? i + 1 : i, note: null, call: null }
  }
  const last = t.parts[t.parts.length - 1]
  const table = findByName(tables, last)
  let next = i + 1
  let alias: string | null = null
  let call = written(last)
  if (word(ts[next]) === 'AS') next++
  const a = ts[next]
  if (isName(a) && a.parts.length === 1 && !a.open) {
    alias = a.parts[0].text
    call = written(a.parts[0])
    next++
  }
  if (table) return { slot: { kind: 'table', table, alias }, next, note: null, call }
  const partial = tables.some((tb) =>
    last.quoted ? tb.name.startsWith(last.text) : tb.name.toUpperCase().startsWith(last.text.toUpperCase()),
  )
  return { slot: { kind: partial ? 'typing' : 'unknown', text: last.text }, next, note: null, call: null }
}

type Side = 'base' | 'join'

const startsWithName = (part: NamePart, actual: string) =>
  part.quoted ? actual.startsWith(part.text) : actual.toUpperCase().startsWith(part.text.toUpperCase())

type Resolved = { side: Side; column: string } | { ambiguous: string } | { problem: string }

/**
 * ON 조건의 컬럼 하나를 어느 테이블의 어떤 컬럼인지로 푼다.
 * 아직 쓰는 중(어떤 이름의 앞부분)이면 null, 이름이 맞지 않으면 problem에 이유.
 */
function resolveColumn(t: Tok | undefined, sides: Record<Side, Extract<Slot, { kind: 'table' }>>): Resolved | null {
  if (!isName(t) || t.open) return null
  const col = t.parts[t.parts.length - 1]
  const qualifier = t.parts.length >= 2 ? t.parts[t.parts.length - 2] : null
  const sideNames: Side[] = ['base', 'join']
  const callName = (s: Side) => sides[s].alias ?? sides[s].table.name
  if (qualifier) {
    const side = sideNames.find((s) => sameName(qualifier, callName(s)))
    if (!side) {
      const aliased = sideNames.find((s) => sides[s].alias && sameName(qualifier, sides[s].table.name))
      if (aliased) {
        const alias = sides[aliased].alias!
        const found = findByName(sides[aliased].table.columns, col)
        return { problem: `${qualifier.text}에는 별칭 ${alias}를 붙였으므로 ${alias}.${found?.name ?? col.text}로 써야 합니다` }
      }
      if (sideNames.some((s) => startsWithName(qualifier, callName(s)))) return null
      return { problem: `${qualifier.text}라는 테이블이나 별칭이 없습니다 (${sideNames.map(callName).join(', ')} 중에서 쓰세요)` }
    }
    const found = findByName(sides[side].table.columns, col)
    if (found) return { side, column: found.name }
    if (sides[side].table.columns.some((c) => startsWithName(col, c.name))) return null
    return { problem: `${sides[side].table.name}에 ${col.text} 컬럼이 없습니다` }
  }
  const hits = sideNames
    .map((s) => ({ side: s, found: findByName(sides[s].table.columns, col) }))
    .filter((h) => h.found)
  if (hits.length === 2) return { ambiguous: hits[0].found!.name }
  if (hits.length === 1) return { side: hits[0].side, column: hits[0].found!.name }
  const typing = sideNames.some(
    (s) => startsWithName(col, callName(s)) || sides[s].table.columns.some((c) => startsWithName(col, c.name)),
  )
  return typing ? null : { problem: `${col.text} 컬럼이 두 테이블 어디에도 없습니다` }
}

function readOn(
  cond: Tok[],
  base: Slot,
  join: Slot,
): { on: JoinShape['on']; note: string | null; issue: string | null } {
  const none = { on: null, note: null, issue: null }
  if (base.kind !== 'table' || join.kind !== 'table') return none
  const complex = { on: null, note: later('여러 조건이나 = 아닌 조건'), issue: null }
  if (cond.some((t) => word(t) === 'AND' || word(t) === 'OR' || word(t) === 'NOT')) return complex
  const opTok = cond[1]
  if (opTok && !(opTok.type === 'op' && opTok.text === '=')) return complex
  if (cond.length > 3) return complex
  const sides = { base, join }
  const a = resolveColumn(cond[0], sides)
  const b = resolveColumn(cond[2], sides)
  for (const r of [a, b]) {
    if (r && 'ambiguous' in r) {
      return { on: null, note: `${r.ambiguous} 컬럼이 두 테이블에 모두 있어 앞에 테이블 이름이나 별칭을 붙여야 합니다`, issue: null }
    }
  }
  for (const r of [a, b]) {
    if (r && 'problem' in r) return { on: null, note: null, issue: r.problem }
  }
  if (!a || !b || !('side' in a) || !('side' in b)) return none
  if (a.side === b.side) return { on: null, note: later('같은 테이블끼리 비교하는 조건'), issue: null }
  return a.side === 'base'
    ? { on: { left: a.column, right: b.column }, note: null, issue: null }
    : { on: { left: b.column, right: a.column }, note: null, issue: null }
}

/** 지금까지 쓴 SQL에서 커서가 있는 문장의 FROM/JOIN 구조를 읽는다. 쓰다 만 상태도 읽는다. */
export function readShape(doc: string, cursor: number, tables: TableInfo[]): QueryShape {
  const statement = statementAt(doc, cursor)
  if (!statement) return { state: 'empty' }
  const ts = tokens(doc, statement).filter((t) => !(t.type === 'punct' && t.text === ';'))
  if (ts.length === 0) return { state: 'empty' }
  const first = ts[0]
  const firstWord = first.type === 'name' && first.parts.length === 1 ? first.parts[0].text.toUpperCase() : null
  if (firstWord === 'WITH') {
    return { state: 'select', base: { kind: 'none' }, join: null, where: null, order: null, picked: null, group: null, output: null, distinct: false, limit: null, note: later('WITH') }
  }
  if (firstWord === 'INSERT' || firstWord === 'UPDATE' || firstWord === 'DELETE') {
    return readDml(doc, ts, tables, firstWord) ?? { state: 'other', keyword: firstWord }
  }
  if (firstWord !== 'SELECT') return firstWord ? { state: 'other', keyword: firstWord } : { state: 'empty' }

  let note: string | null = null
  const noteOnce = (n: string | null) => {
    if (n && !note) note = n
  }
  const fromIdx = ts.findIndex((t) => word(t) === 'FROM')
  const firstItem = word(ts[1]) ?? plainWord(ts[1])
  const distinctWord = firstItem === 'DISTINCT' || firstItem === 'UNIQUE'
  for (let k = distinctWord ? 2 : 1; k < (fromIdx < 0 ? ts.length : fromIdx); k++) {
    const w = word(ts[k])
    if (w && ROW_CLAUSES[w]) noteOnce(later(ROW_CLAUSES[w]))
  }
  if (fromIdx < 0) return { state: 'empty' }

  const baseRead = readTable(ts, fromIdx + 1, tables)
  noteOnce(baseRead.note)
  const base = baseRead.slot
  let i = baseRead.next
  let join: JoinShape | null = null
  let joinCall: string | null = null

  if (ts[i]?.type === 'punct' && (ts[i] as { text: string }).text === ',') {
    noteOnce(later('쉼표로 잇는 조인'))
    i = ts.length
  }

  const start = readJoinStart(ts, i)
  if (start && base.kind !== 'none') {
    if (start.kind === 'CROSS' || start.kind === 'NATURAL') {
      noteOnce(later(`${start.kind} JOIN`))
      i = ts.length
    } else {
      const tableRead = readTable(ts, start.next, tables)
      noteOnce(tableRead.note)
      joinCall = tableRead.call
      i = tableRead.next
      let on: JoinShape['on'] = null
      let issue: string | null = null
      if (word(ts[i]) === 'USING') {
        noteOnce(later('USING'))
        i++
      } else if (word(ts[i]) === 'ON') {
        let end = i + 1
        while (end < ts.length && !isJoinWord(ts[end]) && !CLAUSE_END.has(word(ts[end]) ?? plainWord(ts[end]) ?? '')) end++
        const read = readOn(ts.slice(i + 1, end), base, tableRead.slot)
        on = read.on
        issue = read.issue
        noteOnce(read.note)
        i = end
      }
      join = { kind: start.kind, table: tableRead.slot, on, issue }
    }
  }

  let where: WhereShape | null = null
  let whereCt: Tok[] = []
  let limit: LimitShape | null = null
  let order: OrderShape | null = null
  let groupRead: { keys: string[]; complete: boolean; text: string } | null = null
  let groupUnsupported = false
  let having: GroupShape['having'] = null
  const selectItems = readSelectItems(doc, ts.slice(1, fromIdx))
  for (; i < ts.length; i++) {
    if (readJoinStart(ts, i)) {
      noteOnce(later(join ? '두 번째 JOIN' : 'JOIN'))
      break
    }
    const w = word(ts[i])
    if (w === 'WHERE' && !where) {
      let end = i + 1
      while (end < ts.length && !CLAUSE_END.has(word(ts[end]) ?? plainWord(ts[end]) ?? '')) end++
      const ct = ts.slice(i + 1, end)
      const text = ct.length ? stripComments(doc.slice(ct[0].from, ct[ct.length - 1].to)).trim() : ''
      where = {
        text,
        complete: looksComplete(ct),
        blocked: blockedWord(text),
        unsupported: null,
        baseCall: baseRead.call,
        joinCall,
      }
      whereCt = ct
      i = end - 1
      continue
    }
    if ((w === 'OFFSET' || w === 'FETCH' || w === 'LIMIT') && !limit) {
      const read = readLimit(ts, i)
      if (read.unsupported) noteOnce(later(read.unsupported))
      else limit = read.limit
      i = read.next - 1
      continue
    }
    if (w === 'GROUP' && word(ts[i + 1]) === 'BY' && !groupRead && !groupUnsupported) {
      let end = i + 2
      while (end < ts.length && !CLAUSE_END.has(word(ts[end]) ?? '')) end++
      const ct = ts.slice(i + 2, end)
      const special = ct.map((t) => word(t) ?? plainWord(t)).find((x) => x === 'ROLLUP' || x === 'CUBE' || x === 'GROUPING')
      if (special) {
        groupUnsupported = true
        noteOnce(later(special === 'GROUPING' ? 'GROUPING SETS' : special))
      } else {
        const items = ct.length ? splitTop(ct) : []
        groupRead = {
          keys: items.filter((it) => it.length > 0).map((it) => sliceText(doc, it)),
          complete: looksComplete(ct) && items.length > 0 && items.every((it) => it.length > 0),
          text: sliceText(doc, ct),
        }
      }
      i = end - 1
      continue
    }
    if (w === 'HAVING' && !having) {
      let end = i + 1
      while (end < ts.length && !CLAUSE_END.has(word(ts[end]) ?? '')) end++
      const ct = ts.slice(i + 1, end)
      const text = sliceText(doc, ct)
      having = { text, complete: looksComplete(ct) && ct.length > 0, blocked: blockedWord(text) }
      i = end - 1
      continue
    }
    if (w === 'ORDER' && word(ts[i + 1]) === 'BY' && !order) {
      let end = i + 2
      while (end < ts.length && !ORDER_END.has(word(ts[end]) ?? plainWord(ts[end]) ?? '')) end++
      order = readOrder(doc, ts.slice(i + 2, end), selectItems, baseRead.call, joinCall)
      i = end - 1
      continue
    }
    if (w && ROW_CLAUSES[w]) noteOnce(later(ROW_CLAUSES[w]))
  }
  const aggregates = selectItems.filter(isAggregate).map((it) => it.expr)
  let group: GroupShape | null = null
  if (groupRead) {
    group = {
      keys: groupRead.keys,
      aggregates,
      having,
      complete: groupRead.complete,
      blocked: blockedWord(groupRead.text),
      implicit: false,
      call: baseRead.call,
      joinCall,
    }
  } else if (!groupUnsupported && aggregates.length > 0) {
    group = { keys: [], aggregates, having, complete: true, blocked: null, implicit: true, call: baseRead.call, joinCall }
  } else if (having) {
    noteOnce(later('HAVING'))
  }
  let distinct = distinctWord
  if (distinct && group) {
    noteOnce(later('GROUP BY와 함께 쓴 DISTINCT'))
    distinct = false
  }
  // ROWNUM 조건: GROUP BY·DISTINCT는 WHERE를 그대로 DB에 보내므로 그때는 떼어 내지 않는다.
  if (where && where.complete && !group && !distinct && !limit) {
    const r = readRownum(doc, whereCt)
    if (r === 'unsupported') {
      where = { ...where, unsupported: ROWNUM_SHAPES }
    } else if (r) {
      limit = r.limit
      where = r.rest ? { ...where, text: r.rest, blocked: blockedWord(r.rest) } : null
    }
  }
  if (limit && group) {
    noteOnce(later('GROUP BY와 함께 쓴 행 개수 제한'))
    limit = null
  } else if (limit && distinct) {
    noteOnce(later('DISTINCT와 함께 쓴 행 개수 제한'))
    limit = null
  }
  const output = readOutput(doc, ts.slice(distinctWord ? 2 : 1, fromIdx), selectItems, base, baseRead.call, join?.table ?? null, joinCall)
  return { state: 'select', base, join, where, order, picked: pick(selectItems, base, join?.table ?? null), group, output, distinct, limit, note }
}

const isInt = (t: Tok | undefined) => t?.type === 'literal' && /^\d+$/.test(t.text)

/**
 * OFFSET m ROWS / FETCH FIRST|NEXT n ROWS ONLY / LIMIT n OFFSET m 를 읽는다.
 * 아직 보여 주지 않는 모양(PERCENT, WITH TIES)이면 unsupported에 그 이름.
 */
function readLimit(ts: Tok[], start: number): { limit: LimitShape; unsupported: string | null; next: number } {
  let i = start
  const limit: LimitShape = { count: null, offset: 0, syntax: 'FETCH', complete: true, issue: null }
  const out = (unsupported: string | null = null) => ({ limit, unsupported, next: i })
  const incomplete = () => {
    limit.complete = false
    return out()
  }
  const rowsWord = () => {
    const w = plainWord(ts[i])
    if (w === 'ROW' || w === 'ROWS') {
      i++
      return true
    }
    return false
  }
  if (word(ts[i]) === 'LIMIT') {
    limit.syntax = 'LIMIT'
    i++
    if (!isInt(ts[i])) return incomplete()
    limit.count = Number((ts[i] as { text: string }).text)
    i++
    if (word(ts[i]) === 'OFFSET') {
      i++
      if (!isInt(ts[i])) return incomplete()
      limit.offset = Number((ts[i] as { text: string }).text)
      i++
    }
    return out()
  }
  if (word(ts[i]) === 'OFFSET') {
    i++
    if (!isInt(ts[i])) return incomplete()
    limit.offset = Number((ts[i] as { text: string }).text)
    i++
    rowsWord()
  }
  if (word(ts[i]) !== 'FETCH') return out()
  i++
  const firstNext = plainWord(ts[i])
  if (firstNext !== 'FIRST' && firstNext !== 'NEXT') return incomplete()
  i++
  limit.count = 1
  if (isInt(ts[i])) {
    limit.count = Number((ts[i] as { text: string }).text)
    i++
  }
  if (plainWord(ts[i]) === 'PERCENT') return out('FETCH … PERCENT')
  if (!rowsWord()) return incomplete()
  if (plainWord(ts[i]) === 'ONLY') {
    i++
    return out()
  }
  if (word(ts[i]) === 'WITH' && plainWord(ts[i + 1]) === 'TIES') return out('FETCH … WITH TIES')
  return incomplete()
}

const ROWNUM_SHAPES = 'ROWNUM 조건은 ROWNUM <= n, ROWNUM < n, ROWNUM = 1 모양만 미리 보여 줍니다'
const mentions = (doc: string, ts: Tok[], name: string) =>
  ts.length > 0 && new RegExp(String.raw`\b${name}\b`, 'i').test(sliceText(doc, ts).replace(/'(?:[^']|'')*'?|"(?:[^"]|"")*"?/g, ' '))

/**
 * WHERE 맨 바깥 AND로 이은 ROWNUM <= n 같은 조건을 행 개수 제한으로 떼어 낸다.
 * rest는 남은 조건(없으면 null). ROWNUM이 다른 모양으로 쓰였으면 'unsupported'.
 */
function readRownum(doc: string, ct: Tok[]): { limit: LimitShape; rest: string | null } | 'unsupported' | null {
  if (!mentions(doc, ct, 'ROWNUM')) return null
  if (ct.some((t) => word(t) === 'OR')) return 'unsupported'
  const terms: Tok[][] = [[]]
  let inBetween = false
  for (const t of ct) {
    const w = word(t) ?? plainWord(t)
    if (w === 'BETWEEN') inBetween = true
    if (w === 'AND') {
      if (inBetween) {
        inBetween = false
      } else {
        terms.push([])
        continue
      }
    }
    terms[terms.length - 1].push(t)
  }
  let limit: LimitShape | null = null
  const rest: Tok[][] = []
  for (const term of terms) {
    if (!mentions(doc, term, 'ROWNUM')) {
      rest.push(term)
      continue
    }
    if (limit || term.length !== 3 || term[1].type !== 'op') return 'unsupported'
    const flipped = plainWord(term[2]) === 'ROWNUM'
    const num = flipped ? term[0] : term[2]
    if (plainWord(flipped ? term[2] : term[0]) !== 'ROWNUM' || !isInt(num)) return 'unsupported'
    const n = Number((num as { text: string }).text)
    const op = flipped ? ({ '>=': '<=', '>': '<', '=': '=' } as Record<string, string>)[term[1].text] : term[1].text
    const base = { offset: 0, syntax: 'ROWNUM' as const, complete: true }
    if (op === '<=') limit = { ...base, count: n, issue: null }
    else if (op === '<') limit = { ...base, count: Math.max(n - 1, 0), issue: null }
    else if (op === '=')
      limit = n === 1
        ? { ...base, count: 1, issue: null }
        : { ...base, count: 0, issue: `ROWNUM은 1부터 차례로 붙으므로 ROWNUM = ${n}는 행이 하나도 나오지 않습니다` }
    else return 'unsupported'
  }
  if (!limit) return 'unsupported'
  return { limit, rest: rest.length ? rest.map((r) => sliceText(doc, r)).join(' AND ') : null }
}

/** 따옴표가 필요 없는 이름(대문자로 시작하는 보통 이름)인지 */
const plainIdent = (name: string) => /^[A-Z][A-Z0-9_$#]*$/.test(name)
const ident = (name: string) => (plainIdent(name) ? name : `"${name.replace(/"/g, '""')}"`)

/** SELECT 목록을 결과 컬럼으로 읽는다. *와 별칭.*는 컬럼으로 펼친다. */
function readOutput(
  doc: string,
  listTs: Tok[],
  items: SelectItem[],
  base: Slot,
  baseCall: string | null,
  join: Slot | null,
  joinCall: string | null,
): OutputShape | null {
  if (items.length === 0) return null
  const sides: { slot: Extract<Slot, { kind: 'table' }>; call: string | null }[] = []
  if (base.kind === 'table') sides.push({ slot: base, call: baseCall })
  if (join?.kind === 'table') sides.push({ slot: join, call: joinCall })
  const qualify = sides.length > 1
  const expand = (side: (typeof sides)[number], qualified: boolean) =>
    side.slot.table.columns.map((c) => ({
      expr: qualified && side.call ? `${side.call}.${ident(c.name)}` : ident(c.name),
      label: c.name,
      computed: false,
    }))
  const out: OutputItem[] = []
  for (const it of items) {
    const only = it.ts
    if (only.length === 1 && only[0].type === 'op' && only[0].text === '*') {
      for (const s of sides) out.push(...expand(s, qualify))
      continue
    }
    if (only.length === 2 && only[0].type === 'name' && only[0].open && only[1].type === 'op' && only[1].text === '*') {
      const q = only[0].parts[only[0].parts.length - 1]
      const side = sides.find((s) => sameName(q, s.slot.alias ?? s.slot.table.name))
      if (side) out.push(...expand(side, true))
      continue
    }
    const plain = only.length === 1 && only[0].type === 'name' && !only[0].open && word(only[0]) === null
    const name = plain ? (only[0] as Extract<Tok, { type: 'name' }>).parts.at(-1)!.text : null
    out.push({ expr: it.expr, label: it.alias ?? name ?? it.expr, computed: !plain })
  }
  const text = sliceText(doc, listTs)
  const pieces = splitTop(listTs)
  const code = text.replace(/'(?:[^']|'')*'?/g, "''")
  const unsupported = /\bOVER\s*\(/i.test(code)
    ? '분석 함수(OVER) 컬럼은 아직 계산해 보여 주지 않습니다'
    : /\bROWNUM\b/i.test(code)
      ? 'ROWNUM 컬럼은 아직 계산해 보여 주지 않습니다'
      : null
  return {
    items: out,
    complete: looksComplete(listTs) && pieces.every((p) => p.length > 0),
    blocked: blockedWord(text),
    unsupported,
    call: baseCall,
    joinCall,
  }
}

const AGGREGATE = /\b(?:COUNT|SUM|AVG|MIN|MAX|LISTAGG|STDDEV|VARIANCE|MEDIAN|COLLECT|STATS_MODE)\s*\(/i

/** 집계 함수를 쓴 SELECT 항목. OVER가 붙은 분석 함수는 아니다. */
function isAggregate(item: SelectItem): boolean {
  const code = item.expr.replace(/'(?:[^']|'')*'?/g, "''")
  return AGGREGATE.test(code) && !/\bOVER\s*\(/i.test(code)
}

/** ORDER BY가 끝나는 단어 */
const ORDER_END = new Set(['FETCH', 'LIMIT', 'OFFSET', 'FOR'])

/** 식 끝에 와도 별칭이 아닌 단어 */
const NOT_ALIAS = new Set(['END', 'NULL', 'TRUE', 'FALSE'])

/** SELECT 목록의 항목 하나: 식의 토큰, 쓴 그대로의 식, 결과 별칭 */
type SelectItem = { ts: Tok[]; expr: string; alias: string | null }

const isComma = (t: Tok | undefined) => t?.type === 'punct' && t.text === ','

function splitTop(ts: Tok[]): Tok[][] {
  const out: Tok[][] = [[]]
  for (const t of ts) {
    if (isComma(t)) out.push([])
    else out[out.length - 1].push(t)
  }
  return out
}

const sliceText = (doc: string, ts: Tok[]) => (ts.length ? stripComments(doc.slice(ts[0].from, ts[ts.length - 1].to)).trim() : '')

/** SELECT와 FROM 사이를 항목으로 나눈다. 결과 별칭(AS 이름, 또는 식 뒤의 이름)은 따로 둔다. */
function readSelectItems(doc: string, ts: Tok[]): SelectItem[] {
  let list = ts
  while (list.length && ['DISTINCT', 'ALL', 'UNIQUE'].includes(word(list[0]) ?? plainWord(list[0]) ?? '')) list = list.slice(1)
  if (list.length === 0) return []
  return splitTop(list)
    .filter((it) => it.length > 0)
    .map((it) => {
      let body = it
      let alias: string | null = null
      const asAt = it.findIndex((t) => word(t) === 'AS')
      if (asAt >= 0) {
        const a = it[asAt + 1]
        alias = a && a.type === 'name' ? a.parts[a.parts.length - 1].text : null
        body = it.slice(0, asAt)
      } else if (it.length >= 2) {
        const last = it[it.length - 1]
        const prev = it[it.length - 2]
        const prevEndsExpr = prev.type === 'name' ? !prev.open : prev.type === 'literal' || prev.type === 'parens'
        if (last.type === 'name' && last.parts.length === 1 && !last.open && prevEndsExpr && !NOT_ALIAS.has(plainWord(last) ?? '')) {
          alias = last.parts[0].text
          body = it.slice(0, -1)
        }
      }
      return { ts: body, expr: sliceText(doc, body), alias }
    })
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$#]*)`
const REF = new RegExp(String.raw`(${IDENT})\s*\.\s*(${IDENT})|(${IDENT})`, 'gu')

function part(text: string): NamePart {
  return text.startsWith('"') ? { text: text.slice(1, -1).replace(/""/g, '"'), quoted: true } : { text, quoted: false }
}

/** 고른 컬럼을 테이블별로 모은다. 식 속 컬럼도 센다. 문자열·함수 이름은 컬럼이 아니다. */
function pick(items: SelectItem[], base: Slot, join: Slot | null): Picked | null {
  if (items.length === 0) return null
  const sides: { key: 'base' | 'join'; slot: Extract<Slot, { kind: 'table' }> }[] = []
  if (base.kind === 'table') sides.push({ key: 'base', slot: base })
  if (join?.kind === 'table') sides.push({ key: 'join', slot: join })
  const out: { base: 'all' | Set<string>; join: 'all' | Set<string> } = { base: new Set(), join: new Set() }
  const add = (key: 'base' | 'join', col: string) => {
    const set = out[key]
    if (set !== 'all') set.add(col)
  }
  const callName = (s: (typeof sides)[number]) => s.slot.alias ?? s.slot.table.name
  for (const it of items) {
    const only = it.ts
    if (only.length === 1 && only[0].type === 'op' && only[0].text === '*') {
      out.base = 'all'
      out.join = 'all'
      continue
    }
    if (only.length === 2 && only[0].type === 'name' && only[0].open && only[1].type === 'op' && only[1].text === '*') {
      const q = only[0].parts[only[0].parts.length - 1]
      const side = sides.find((s) => sameName(q, callName(s)))
      if (side) out[side.key] = 'all'
      continue
    }
    // 문자열은 지우고, 이름 뒤에 (가 오면 함수 이름이므로 건너뛴다.
    const code = it.expr.replace(/'(?:[^']|'')*'?/g, (m) => ' '.repeat(m.length))
    for (const m of code.matchAll(REF)) {
      const after = code.slice((m.index ?? 0) + m[0].length).trimStart()
      if (after.startsWith('(')) continue
      if (m[1] && m[2]) {
        const q = part(m[1])
        const side = sides.find((s) => sameName(q, callName(s)))
        const col = side ? findByName(side.slot.table.columns, part(m[2])) : null
        if (side && col) add(side.key, col.name)
      } else if (m[3]) {
        for (const s of sides) {
          const col = findByName(s.slot.table.columns, part(m[3]))
          if (col) add(s.key, col.name)
        }
      }
    }
  }
  const order = (key: 'base' | 'join', v: 'all' | Set<string>): 'all' | string[] => {
    if (v === 'all') return 'all'
    const side = sides.find((s) => s.key === key)
    return side ? side.slot.table.columns.map((c) => c.name).filter((c) => v.has(c)) : []
  }
  return { base: order('base', out.base), join: order('join', out.join) }
}

/** ORDER BY 항목을 읽는다. 위치 번호와 SELECT 별칭은 그 식으로 바꾼다. */
function readOrder(doc: string, ct: Tok[], select: SelectItem[], call: string | null, joinCall: string | null): OrderShape {
  const text = sliceText(doc, ct)
  let issue: string | null = null
  let complete = looksComplete(ct)
  const items: OrderItem[] = []
  for (const raw of ct.length ? splitTop(ct) : []) {
    let body = raw
    let dir: OrderItem['dir'] = null
    let nulls: OrderItem['nulls'] = null
    const tail = (k: number) => plainWord(body[body.length - k])
    if ((tail(1) === 'FIRST' || tail(1) === 'LAST') && tail(2) === 'NULLS') {
      nulls = tail(1) as 'FIRST' | 'LAST'
      body = body.slice(0, -2)
    } else if (tail(1) === 'NULLS') {
      complete = false
      body = body.slice(0, -1)
    }
    if (tail(1) === 'ASC' || tail(1) === 'DESC') {
      dir = tail(1) as 'ASC' | 'DESC'
      body = body.slice(0, -1)
    }
    if (body.length === 0) {
      complete = false
      continue
    }
    let expr = sliceText(doc, body)
    const only = body.length === 1 ? body[0] : null
    if (only?.type === 'literal' && /^\d+$/.test(only.text)) {
      const n = Number(only.text)
      const target = select[n - 1]
      if (!target || target.ts.length === 1 && target.ts[0].type === 'op') {
        issue ??= `ORDER BY ${n}: SELECT에 ${n}번째 항목이 없습니다`
        complete = false
        continue
      }
      expr = target.expr
    } else if (only?.type === 'name' && only.parts.length === 1 && !only.open) {
      const aliased = select.find((s) => s.alias !== null && sameName(only.parts[0], s.alias))
      if (aliased) expr = aliased.expr
    }
    items.push({ expr, dir, nulls })
  }
  return { text, items, complete: complete && items.length > 0, blocked: blockedWord(text), issue, call, joinCall }
}

/** 괄호 안을 맨 바깥 쉼표로 나눈다(문자열·안쪽 괄호 속 쉼표는 그대로). */
function splitList(inner: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < inner.length && !(inner[j] === c && inner[j + 1] !== c)) j += inner[j] === c ? 2 : 1
      cur += inner.slice(i, j + 1)
      i = j
      continue
    }
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
      continue
    }
    cur += c
  }
  out.push(cur.trim())
  return out
}

const parensInner = (doc: string, t: Tok) => doc.slice(t.from + 1, (t as { closed: boolean }).closed ? t.to - 1 : t.to)

/** INSERT·UPDATE·DELETE를 읽는다. INSERT ALL처럼 아직 미리 보여 주지 않는 모양이면 null. */
function readDml(doc: string, ts: Tok[], tables: TableInfo[], kind: DmlShape['kind']): DmlShape | null {
  let i = 1
  if (kind === 'INSERT') {
    if (word(ts[1]) !== 'INTO') return null
    i = 2
  } else if (kind === 'DELETE' && word(ts[1]) === 'FROM') {
    i = 2
  }
  const tableRead = readTable(ts, i, tables)
  i = tableRead.next
  const shape: DmlShape = {
    state: 'dml',
    kind,
    table: tableRead.slot,
    call: tableRead.call,
    where: null,
    sets: [],
    columns: [],
    values: [],
    select: null,
    complete: tableRead.slot.kind === 'table',
    blocked: null,
  }
  const pieces: string[] = []
  const readWhere = () => {
    if (word(ts[i]) !== 'WHERE') return
    let end = i + 1
    while (end < ts.length && word(ts[end]) !== 'RETURNING') end++
    const ct = ts.slice(i + 1, end)
    const text = sliceText(doc, ct)
    shape.where = { text, complete: looksComplete(ct), blocked: blockedWord(text) }
    if (!shape.where.complete) shape.complete = false
    pieces.push(text)
    i = end
  }
  if (kind === 'DELETE') {
    readWhere()
  } else if (kind === 'UPDATE') {
    if (word(ts[i]) !== 'SET') {
      shape.complete = false
    } else {
      let end = i + 1
      while (end < ts.length && word(ts[end]) !== 'WHERE' && word(ts[end]) !== 'RETURNING') end++
      const items = splitTop(ts.slice(i + 1, end))
      for (const it of items) {
        const eq = it.findIndex((t) => t.type === 'op' && t.text === '=')
        const col = it[0]
        const exprToks = eq >= 0 ? it.slice(eq + 1) : []
        if (eq !== 1 || !col || col.type !== 'name' || col.open || !looksComplete(exprToks)) {
          shape.complete = false
          continue
        }
        const expr = sliceText(doc, exprToks)
        shape.sets.push({ column: col.parts[col.parts.length - 1].text, expr })
        pieces.push(expr)
      }
      if (shape.sets.length === 0) shape.complete = false
      i = end
      readWhere()
    }
  } else {
    if (ts[i]?.type === 'parens') {
      const t = ts[i]
      shape.columns = splitList(parensInner(doc, t))
      if (!(t as { closed: boolean }).closed || shape.columns.some((c) => c === '')) shape.complete = false
      i++
    }
    if (word(ts[i]) === 'VALUES') {
      i++
      let expectRow = true
      for (; i < ts.length; i++) {
        const t = ts[i]
        if (t.type === 'parens' && expectRow) {
          const row = splitList(parensInner(doc, t))
          if (!(t as { closed: boolean }).closed || row.some((v) => v === '')) shape.complete = false
          shape.values.push(row)
          pieces.push(...row)
          expectRow = false
        } else if (isComma(t) && !expectRow) {
          expectRow = true
        } else {
          break
        }
      }
      if (shape.values.length === 0 || expectRow) shape.complete = false
    } else if (word(ts[i]) === 'SELECT') {
      const rest = ts.slice(i)
      shape.select = sliceText(doc, rest)
      if (!looksComplete(rest) || !rest.some((t) => word(t) === 'FROM')) shape.complete = false
      pieces.push(shape.select)
    } else {
      shape.complete = false
    }
  }
  shape.blocked = pieces.map(blockedWord).find((b) => b !== null) ?? null
  if (shape.where?.blocked) shape.blocked ??= shape.where.blocked
  return shape
}
