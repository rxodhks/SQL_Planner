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

export type QueryShape =
  | { state: 'empty' }
  | { state: 'other'; keyword: string }
  | { state: 'select'; base: Slot; join: JoinShape | null; note: string | null }

const parser = sql({ dialect: PLSQL }).language.parser

type NamePart = { text: string; quoted: boolean }
type Tok =
  | { type: 'name'; parts: NamePart[]; open: boolean }
  | { type: 'parens' }
  | { type: 'op'; text: string }
  | { type: 'punct'; text: string }
  | { type: 'literal' }

/** 다른 문맥에서 이름이 아니라 키워드로 보는 단어들. */
const RESERVED = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'HAVING', 'ORDER', 'UNION', 'MINUS', 'INTERSECT', 'EXCEPT',
  'LEFT', 'RIGHT', 'FULL', 'INNER', 'OUTER', 'CROSS', 'NATURAL', 'JOIN', 'ON', 'USING', 'AS', 'AND', 'OR',
  'NOT', 'FETCH', 'LIMIT', 'OFFSET', 'CONNECT', 'START', 'WITH', 'DISTINCT', 'WINDOW', 'QUALIFY', 'FOR',
])

/** 행 집합을 바꾸는 절. 아직 시각화하지 않으므로 안내한다. */
const ROW_CLAUSES: Record<string, string> = {
  WHERE: 'WHERE',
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
  type Raw = { kind: 'part'; part: NamePart } | { kind: 'dot' } | { kind: 'tok'; tok: Tok }
  const raw: Raw[] = []
  const leaf = (n: SyntaxNode) => {
    const text = doc.slice(n.from, n.to)
    // 쓰다 만 곳에 분석기가 넣는 빈 오류 표시(⚠)는 건너뛴다.
    if (n.type.isError || text.trim() === '') return
    switch (n.name) {
      case 'LineComment':
      case 'BlockComment':
        return
      case 'Parens':
        raw.push({ kind: 'tok', tok: { type: 'parens' } })
        return
      case '.':
        raw.push({ kind: 'dot' })
        return
      case 'String':
        if (text.startsWith('"')) {
          raw.push({ kind: 'part', part: { text: text.slice(1, text.endsWith('"') && text.length > 1 ? -1 : undefined).replace(/""/g, '"'), quoted: true } })
        } else {
          raw.push({ kind: 'tok', tok: { type: 'literal' } })
        }
        return
      case 'QuotedIdentifier':
        raw.push({ kind: 'part', part: { text: text.slice(1, -1), quoted: true } })
        return
      case 'Number':
        raw.push({ kind: 'tok', tok: { type: 'literal' } })
        return
      case 'Operator':
        raw.push({ kind: 'tok', tok: { type: 'op', text } })
        return
      case 'Punctuation':
      case ';':
      case '(':
      case ')':
        raw.push({ kind: 'tok', tok: { type: 'punct', text } })
        return
      default:
        if (/^[\p{L}_$#@][\p{L}\p{N}_$#@]*$/u.test(text)) raw.push({ kind: 'part', part: { text, quoted: false } })
        else raw.push({ kind: 'tok', tok: { type: 'op', text } })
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
      out.push({ type: 'punct', text: '.' })
      continue
    }
    const parts = [r.part]
    let open = false
    while (raw[i + 1]?.kind === 'dot') {
      const next = raw[i + 2]
      if (next?.kind === 'part') {
        parts.push(next.part)
        i += 2
      } else {
        open = true
        i += 1
        break
      }
    }
    out.push({ type: 'name', parts, open })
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
function readTable(ts: Tok[], i: number, tables: TableInfo[]): { slot: Slot; next: number; note: string | null } {
  const t = ts[i]
  if (t?.type === 'parens') {
    let next = i + 1
    if (word(ts[next]) === 'AS') next++
    if (isName(ts[next])) next++
    return { slot: { kind: 'none' }, next, note: later('서브쿼리') }
  }
  if (!isName(t) || t.open) {
    return { slot: t && isName(t) ? { kind: 'typing', text: t.parts.map((p) => p.text).join('.') } : { kind: 'waiting' }, next: isName(t) ? i + 1 : i, note: null }
  }
  const last = t.parts[t.parts.length - 1]
  const table = findByName(tables, last)
  let next = i + 1
  let alias: string | null = null
  if (word(ts[next]) === 'AS') next++
  const a = ts[next]
  if (isName(a) && a.parts.length === 1 && !a.open) {
    alias = a.parts[0].text
    next++
  }
  if (table) return { slot: { kind: 'table', table, alias }, next, note: null }
  const partial = tables.some((tb) =>
    last.quoted ? tb.name.startsWith(last.text) : tb.name.toUpperCase().startsWith(last.text.toUpperCase()),
  )
  return { slot: { kind: partial ? 'typing' : 'unknown', text: last.text }, next, note: null }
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
  if (firstWord === 'WITH') return { state: 'select', base: { kind: 'none' }, join: null, note: later('WITH') }
  if (firstWord !== 'SELECT') return firstWord ? { state: 'other', keyword: firstWord } : { state: 'empty' }

  let note: string | null = null
  const noteOnce = (n: string | null) => {
    if (n && !note) note = n
  }
  const fromIdx = ts.findIndex((t) => word(t) === 'FROM')
  for (let k = 1; k < (fromIdx < 0 ? ts.length : fromIdx); k++) {
    const w = word(ts[k])
    if (w && ROW_CLAUSES[w]) noteOnce(later(ROW_CLAUSES[w]))
  }
  if (fromIdx < 0) return { state: 'empty' }

  const baseRead = readTable(ts, fromIdx + 1, tables)
  noteOnce(baseRead.note)
  const base = baseRead.slot
  let i = baseRead.next
  let join: JoinShape | null = null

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
      i = tableRead.next
      let on: JoinShape['on'] = null
      let issue: string | null = null
      if (word(ts[i]) === 'USING') {
        noteOnce(later('USING'))
        i++
      } else if (word(ts[i]) === 'ON') {
        let end = i + 1
        while (end < ts.length && !isJoinWord(ts[end]) && !(word(ts[end]) && ROW_CLAUSES[word(ts[end])!]) && word(ts[end]) !== 'ORDER') end++
        const read = readOn(ts.slice(i + 1, end), base, tableRead.slot)
        on = read.on
        issue = read.issue
        noteOnce(read.note)
        i = end
      }
      join = { kind: start.kind, table: tableRead.slot, on, issue }
    }
  }

  for (; i < ts.length; i++) {
    if (readJoinStart(ts, i)) {
      noteOnce(later(join ? '두 번째 JOIN' : 'JOIN'))
      break
    }
    const w = word(ts[i])
    if (w && ROW_CLAUSES[w]) noteOnce(later(ROW_CLAUSES[w]))
  }
  return { state: 'select', base, join, note }
}
