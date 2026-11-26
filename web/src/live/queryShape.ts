import { readInsertMulti, readMerge, type InsertMultiShape, type MergeShape } from './change'
import { readDdl, type DdlShape } from './ddl'
import { PLSQL, sql } from '@codemirror/lang-sql'
import type { SyntaxNode } from '@lezer/common'
import type { TableInfo } from '../api'

/** 캔버스에 놓일 테이블 자리 하나. */
export type Slot =
  /** subquery가 있으면 인라인 뷰(FROM 속 서브쿼리). 컬럼은 DB가 실행해 알려 준 것. */
  /** cte가 있으면 WITH로 정의한 이름(subquery는 SELECT * FROM 그 이름) */
  | { kind: 'table'; table: TableInfo; alias: string | null; subquery?: string; cte?: string }
  /** 인라인 뷰를 썼지만 아직 컬럼을 모른다(실행 중이거나 쓰는 중). closed: 괄호를 닫았는지 */
  | { kind: 'derived'; sql: string; alias: string | null; closed: boolean; cte?: string }
  /** 이름을 치는 중(어떤 테이블 이름의 앞부분) */
  | { kind: 'typing'; text: string }
  /** 테이블 목록에 없는 이름(dual 같은 시스템 테이블 포함). 미리 볼 수 없다. */
  | { kind: 'unknown'; text: string }
  /** 키워드는 썼고 테이블 이름을 기다리는 중 */
  | { kind: 'waiting' }
  /** 시각화하지 않는 형태(서브쿼리 등). note에 이유가 있다. */
  | { kind: 'none' }

export type JoinKind = 'LEFT' | 'INNER' | 'RIGHT' | 'FULL'

/** 조인을 쓴 모양. COMMA는 FROM a, b(조건 없이 모든 조합). PLUS는 쉼표로 잇고 WHERE에 오라클 (+)로 쓴 바깥 조인. */
export type JoinHow = 'ON' | 'USING' | 'NATURAL' | 'CROSS' | 'COMMA' | 'PLUS'

export type JoinShape = {
  kind: JoinKind
  how: JoinHow
  table: Slot
  /** 조건·식에서 이 테이블을 부르는 이름(별칭 또는 쓴 테이블 이름) */
  call: string | null
  /** 컬럼 하나끼리 =로 이은 조건이면 강조할 두 컬럼(left는 앞 테이블, right는 이 테이블). 아니면 null. */
  on: { left: string; right: string } | null
  /** DB에 보낼 짝 조건(USING·NATURAL은 같은 뜻의 = 조건으로 바꾼 것). 아직 쓰는 중이면 null. */
  cond: string | null
  /** 조건 없이 모든 조합(CROSS JOIN, 쉼표, 공통 컬럼 없는 NATURAL) */
  cross: boolean
  /** USING·NATURAL로 합쳐지는 컬럼. 결과에서 한 번만 나오고, 한정자 없이 쓰면 expr(COALESCE)와 같다. */
  using: { name: string; expr: string }[]
  /** 조건을 다 쓴 것 같은데 이름이 맞지 않을 때 그 이유. 아직 쓰는 중이면 null. */
  issue: string | null
}

/** 짝을 정할 수 있는 조인인지(테이블을 알고, 조건을 다 썼거나 조건이 필요 없다). */
export const joinReady = (j: JoinShape | null | undefined): boolean =>
  !!j && j.table.kind === 'table' && !j.issue && (j.cross || j.cond !== null)

/** WHERE 속 서브쿼리. role은 쓰인 자리, correlated는 바깥 테이블을 불러 따로 실행할 수 없는지. */
export type SubqueryUse = {
  sql: string
  role: 'IN' | 'NOT IN' | 'EXISTS' | 'NOT EXISTS' | 'ANY' | 'ALL' | 'SCALAR' | 'OTHER'
  correlated: boolean
}

/** WHERE 절. text는 쓴 그대로의 조건, baseCall/joinCall은 조건에서 테이블을 부르는 이름(별칭 또는 쓴 테이블 이름). */
export type WhereShape = {
  text: string
  /** 쓰다 만 상태가 아닌 것 같으면 true. true일 때만 DB에 판정을 묻는다. */
  complete: boolean
  /** 입력 중에 미리 실행하지 않는 조건이면 걸린 단어 */
  blocked: string | null
  /** 단계 그림 대신 최종 결과 표로만 보여 주는 모양이면 그 이유(이때 단계 계산은 DB에 묻지 않는다) */
  unsupported: string | null
  baseCall: string | null
  joinCall: string | null
  /** 조건 속 서브쿼리(IN, EXISTS, 비교 등) */
  subqueries: SubqueryUse[]
}

/** SELECT에서 고른 컬럼. 'all'은 전부. null이면 아직 고르지 않음(전부 보통으로 보인다). prior는 가운데 조인 테이블들. */
export type Picked = { base: 'all' | string[]; join: 'all' | string[]; prior?: ('all' | string[])[] }

export type OrderItem = { expr: string; dir: 'ASC' | 'DESC' | null; nulls: 'FIRST' | 'LAST' | null }

/** ORDER BY 절. call/joinCall은 기준에서 테이블을 부르는 이름. */
export type OrderShape = {
  text: string
  items: OrderItem[]
  complete: boolean
  blocked: string | null
  /** 위치 번호가 맞지 않는 등, 다 쓴 것 같지만 쓸 수 없는 이유 */
  issue: string | null
  /** 위치 번호가 *의 컬럼을 가리키는데 *가 어떤 컬럼인지 몰라 식을 정할 수 없다(틀린 것은 아니다. 순서는 최종 결과 표에서) */
  unresolved?: boolean
  call: string | null
  joinCall: string | null
}

/** GROUP BY(또는 GROUP BY 없이 집계만 쓴 경우 implicit). aggregates는 SELECT의 집계 식. */
export type GroupShape = {
  keys: string[]
  aggregates: string[]
  /**
   * ROLLUP·CUBE·GROUPING SETS를 쓴 GROUP BY면 쓴 그대로의 기준(keys는 그 속의 식들).
   * 소계·총계 행은 DB가 만든다.
   */
  sets: { kind: 'ROLLUP' | 'CUBE' | 'GROUPING SETS'; text: string; groups: number[][] } | null
  having: { text: string; complete: boolean; blocked: string | null } | null
  complete: boolean
  blocked: string | null
  implicit: boolean
  call: string | null
  joinCall: string | null
  /** SELECT DISTINCT와 함께 쓰면 SELECT 항목: 그룹 결과에서 이 값이 같은 그룹은 한 번만 남는다 */
  distinctOn?: string[] | null
  /** 그룹으로 접은 뒤의 행 개수 제한(FETCH·LIMIT·OFFSET) */
  limit?: LimitShape | null
  /** SELECT의 분석 함수: 그룹으로 접은 행에서 계산한다 */
  windows?: { label: string; expr: string }[]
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
  /** 쓴 문장 그대로(DB가 실행하지 않고 해석만 해 본다) */
  sql?: string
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
  /** 스칼라 서브쿼리를 쓴 항목이 있는지 */
  scalarSubquery: boolean
  /** 분석 함수(OVER)를 쓴 첫 항목. 값은 전체 데이터에서 DB가 계산한다. */
  window: WindowShape | null
  /** *·별칭.*를 모두 컬럼으로 펼쳤는지(없으면 true). 컬럼을 모르는 자리가 있으면 false */
  expanded?: boolean
}

/** OVER (PARTITION BY … ORDER BY …)로 쓴 분석 함수 하나 */
export type WindowShape = {
  label: string
  /** 함수 이름(ROW_NUMBER, SUM 등, 대문자) */
  func: string
  partition: string[]
  order: OrderItem[]
  /** ROWS·RANGE 창 범위를 직접 썼는지 */
  frame: boolean
  complete: boolean
}

/**
 * 문장 전체(WITH 절 뒤)를 그대로 DB에 실행해 최종 결과를 받는 것. 어떤 SELECT든 이것으로 결과가 바뀌어 보인다.
 * complete: 다 쓴 것 같은지, blocked: 입력 중 실행하지 않는 단어
 */
/**
 * 계층 쿼리. sql은 문장 앞에 LEVEL을 "SQLP_LEVEL"로 붙인 것(DB가 몇 단계 아래인지 알려 준다).
 * complete: CONNECT BY(와 쓴 START WITH)를 다 쓴 것 같으면 true.
 */
export type HierarchyShape = {
  start: string | null
  connect: string | null
  nocycle: boolean
  complete: boolean
  blocked: string | null
  sql: string | null
}

/**
 * head: 맨 바깥 FROM의 첫 테이블 이름이 sql 안에서 차지하는 자리([start, end))와 그 뒤 별칭 여부.
 * 데이터를 나눠 계산할 때 이 자리만 지금 구간으로 바꿔 실행한다. 자리가 어긋날 수 있으면(주석·인라인 뷰·스키마 이름) 없다.
 */
export type ResultShape = { sql: string; complete: boolean; blocked: string | null; head?: { start: number; end: number; alias: boolean } }

/** 집합 연산(UNION·INTERSECT·MINUS·EXCEPT)으로 이은 SELECT 하나 */
export type SetBranch = { sql: string; complete: boolean }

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
  /** FETCH FIRST n PERCENT: count는 비율(%) */
  percent?: boolean
  /** FETCH … WITH TIES: n번째 행과 정렬 값이 같은 행까지 남긴다 */
  ties?: boolean
}

/** FROM 뒤 PIVOT (집계 FOR 컬럼 IN (값…)) 또는 UNPIVOT (값 컬럼 FOR 이름 컬럼 IN (컬럼…)) */
export type PivotShape = { kind: 'PIVOT' | 'UNPIVOT'; aggregate: string; column: string; values: string }

export type QueryShape =
  | { state: 'empty' }
  | DmlShape
  | DdlShape
  | MergeShape
  | InsertMultiShape
  | { state: 'other'; keyword: string }
  /** SELECT로 시작하지 않는 조회(PIVOT·VALUES·FROM으로 시작·괄호로 감싼 SELECT): 최종 결과만 DB에 묻는다. */
  | { state: 'query'; keyword: string; with: string | null; result: ResultShape }
  | {
      state: 'setop'
      /** 앞의 WITH 절(있으면). DB에 보내는 모든 쿼리 앞에 붙인다. */
      with: string | null
      branches: SetBranch[]
      /** 가지 사이의 연산(branches보다 하나 적다). 예: 'UNION ALL', 'MINUS' */
      ops: string[]
      /** 문장 전체(마지막 ORDER BY 포함) */
      whole: string
      result: ResultShape
      complete: boolean
      blocked: string | null
      note: string | null
    }
  | {
      state: 'select'
      /** 앞의 WITH 절(있으면). DB에 보내는 모든 쿼리 앞에 붙인다. */
      with: string | null
      /** 문장 전체의 최종 결과 */
      result: ResultShape | null
      base: Slot
      /** 조건·식에서 기준 테이블을 부르는 이름 */
      baseCall: string | null
      /** 셋 이상 이을 때 마지막 조인 앞의 조인들(차례대로). 마지막 조인은 join. */
      prior: JoinShape[]
      join: JoinShape | null
      where: WhereShape | null
      order: OrderShape | null
      picked: Picked | null
      group: GroupShape | null
      output: OutputShape | null
      distinct: boolean
      /** START WITH·CONNECT BY로 쓴 계층 쿼리 */
      hierarchy?: HierarchyShape | null
      pivot?: PivotShape | null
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

/** 행 집합을 바꾸는 절. 단계 그림이 없으면 최종 결과 표로 보여 준다. */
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

/** 단계 그림이 없는 절: DB가 문장 전체를 실행한 최종 결과 표가 입력할 때마다 바뀐다. */
const later = (what: string) => `${what}: DB가 문장 전체를 실행한 최종 결과 표로 바로 보여 줍니다`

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

type JoinStart = { how: 'ON' | 'CROSS' | 'NATURAL'; kind: JoinKind; next: number }

/** i 위치에서 조인 키워드를 읽는다. JOIN까지 쓰지 않았으면 null. */
function readJoinStart(ts: Tok[], i: number): JoinStart | null {
  let j = i
  let kind: JoinKind = 'INNER'
  let how: JoinStart['how'] = 'ON'
  let w = word(ts[j])
  if (w === 'NATURAL') {
    how = 'NATURAL'
    j++
    w = word(ts[j])
  }
  if (w === 'LEFT' || w === 'RIGHT' || w === 'FULL') {
    kind = w
    j++
    if (word(ts[j]) === 'OUTER') j++
  } else if (w === 'INNER') {
    j++
  } else if (w === 'CROSS' && how === 'ON') {
    how = 'CROSS'
    j++
  } else if (w !== 'JOIN') {
    return null
  }
  return word(ts[j]) === 'JOIN' ? { how, kind, next: j + 1 } : null
}

const isJoinWord = (t: Tok | undefined) => ['JOIN', 'LEFT', 'RIGHT', 'FULL', 'INNER', 'CROSS', 'NATURAL'].includes(word(t) ?? '')

/** FROM/JOIN 뒤 테이블 자리와 별칭을 읽는다. */
const written = (p: NamePart) => (p.quoted ? `"${p.text.replace(/"/g, '""')}"` : p.text)

/** 괄호 속이 조회 문장(SELECT·WITH)이면 주석을 뺀 그 문장 */
function subqueryText(doc: string, t: Tok | undefined): string | null {
  if (!t || t.type !== 'parens') return null
  const inner = stripComments(parensInner(doc, t)).trim()
  return /^\(*\s*(SELECT|WITH)\b/i.test(inner) ? inner : null
}

/** 인라인 뷰의 컬럼: subqueryKey(WITH 절, 서브쿼리) → DB가 알려 준 컬럼 */
export type DerivedColumns = ReadonlyMap<string, TableInfo['columns']>
const NO_DERIVED: DerivedColumns = new Map()

/** 서브쿼리를 실행한 결과를 찾는 열쇠. 같은 서브쿼리라도 앞의 WITH가 다르면 다른 결과다. */
export const subqueryKey = (withText: string | null, sql: string) => (withText ? `${withText}\n␞\n${sql}` : sql)

/** FROM을 읽을 때 쓰는 것: 인라인 뷰 컬럼, 앞의 WITH 절, WITH로 정의한 이름들(대문자) */
type FromCtx = { derived: DerivedColumns; withText: string | null; ctes: ReadonlySet<string> }
const NO_CTX: FromCtx = { derived: NO_DERIVED, withText: null, ctes: new Set() }

function readTable(
  doc: string,
  ts: Tok[],
  i: number,
  tables: TableInfo[],
  ctx: FromCtx = NO_CTX,
  /** SELECT의 FROM·JOIN 자리인지(INSERT INTO t (…)·UPDATE t의 테이블 자리가 아니라) */
  inFrom = false,
): { slot: Slot; next: number; note: string | null; call: string | null } {
  const derived = ctx.derived
  const t = ts[i]
  if (t?.type === 'parens') {
    let next = i + 1
    if (word(ts[next]) === 'AS') next++
    let alias: string | null = null
    let call: string | null = null
    const a = ts[next]
    if (isName(a) && a.parts.length === 1 && !a.open && !TABLE_NOT_ALIAS.has(plainWord(a) ?? '')) {
      alias = a.parts[0].text
      call = written(a.parts[0])
      next++
    }
    const sql = subqueryText(doc, t)
    if (!sql) return { slot: { kind: 'none' }, next, note: later('FROM 괄호'), call: null }
    const columns = t.closed ? derived.get(subqueryKey(ctx.withText, sql)) : undefined
    if (columns) return { slot: { kind: 'table', table: { name: alias ?? '인라인 뷰', columns }, alias, subquery: sql }, next, note: null, call }
    return { slot: { kind: 'derived', sql, alias, closed: t.closed }, next, note: null, call }
  }
  // LATERAL (…)과 FROM 속 함수(range(…)·UNNEST(…)·TABLE(…) 등): 컬럼을 미리 알 수 없어 DB가 실행한 최종 결과로 본다.
  if (inFrom && isName(t) && !t.open && ts[i + 1]?.type === 'parens') {
    const lateral = t.parts.length === 1 && !t.parts[0].quoted && t.parts[0].text.toUpperCase() === 'LATERAL'
    let next = i + 2
    if (word(ts[next]) === 'AS') next++
    let call: string | null = null
    const a = ts[next]
    if (isName(a) && a.parts.length === 1 && !a.open && !TABLE_NOT_ALIAS.has(plainWord(a) ?? '')) {
      call = written(a.parts[0])
      next++
      // 별칭 뒤 컬럼 이름 목록: t(i)
      if (ts[next]?.type === 'parens') next++
    }
    const name = t.parts.map((p) => p.text).join('.')
    return { slot: { kind: 'none' }, next, note: later(lateral ? 'LATERAL' : `${name}(…)`), call }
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
  if (isName(a) && a.parts.length === 1 && !a.open && !TABLE_NOT_ALIAS.has(plainWord(a) ?? '')) {
    alias = a.parts[0].text
    call = written(a.parts[0])
    next++
  }
  // WITH로 정의한 이름은 테이블보다 먼저 찾는다(같은 이름의 테이블을 가린다).
  const cte = t.parts.length === 1 ? [...ctx.ctes].find((n) => (last.quoted ? n === last.text : n.toUpperCase() === last.text.toUpperCase())) : undefined
  if (cte !== undefined) {
    const sql = `SELECT * FROM ${written(last)}`
    const columns = derived.get(subqueryKey(ctx.withText, sql))
    if (columns) return { slot: { kind: 'table', table: { name: last.text, columns }, alias, subquery: sql, cte: last.text }, next, note: null, call }
    return { slot: { kind: 'derived', sql, alias, closed: true, cte: last.text }, next, note: null, call }
  }
  if (table) return { slot: { kind: 'table', table, alias }, next, note: null, call }
  // 오라클·H2의 DUAL: 테이블 목록에 없지만 있는 자리. DB가 실행한 최종 결과로 본다.
  if (inFrom && t.parts.length === 1 && !last.quoted && last.text.toUpperCase() === 'DUAL') {
    return { slot: { kind: 'none' }, next, note: later('DUAL'), call }
  }
  const partial = tables.some((tb) =>
    last.quoted ? tb.name.startsWith(last.text) : tb.name.toUpperCase().startsWith(last.text.toUpperCase()),
  )
  return { slot: { kind: partial ? 'typing' : 'unknown', text: last.text }, next, note: null, call: null }
}

type TableSlot = Extract<Slot, { kind: 'table' }>
/** FROM에 놓인 테이블 하나와 그 테이블을 부르는 이름 */
type Scoped = { slot: TableSlot; call: string | null }

const startsWithName = (part: NamePart, actual: string) =>
  part.quoted ? actual.startsWith(part.text) : actual.toUpperCase().startsWith(part.text.toUpperCase())

type Resolved = { side: number; column: string } | { ambiguous: string } | { problem: string }

const callName = (s: Scoped) => s.slot.alias ?? s.slot.table.name
/** 식에서 이 테이블을 부를 때 쓰는 글자(별칭 없는 인라인 뷰는 서버가 붙이는 이름) */
const refName = (s: Scoped) => s.call ?? (s.slot.subquery ? '"SQLP_V"' : ident(s.slot.table.name))

/**
 * 조건의 컬럼 하나를 어느 테이블(sides의 위치)의 어떤 컬럼인지로 푼다.
 * 아직 쓰는 중(어떤 이름의 앞부분)이면 null, 이름이 맞지 않으면 problem에 이유.
 */
function resolveColumn(t: Tok | undefined, sides: Scoped[]): Resolved | null {
  if (!isName(t) || t.open) return null
  const col = t.parts[t.parts.length - 1]
  const qualifier = t.parts.length >= 2 ? t.parts[t.parts.length - 2] : null
  if (qualifier) {
    const side = sides.findIndex((s) => sameName(qualifier, callName(s)))
    if (side < 0) {
      const aliased = sides.find((s) => s.slot.alias && sameName(qualifier, s.slot.table.name))
      if (aliased) {
        const alias = aliased.slot.alias!
        const found = findByName(aliased.slot.table.columns, col)
        return { problem: `${qualifier.text}에는 별칭 ${alias}를 붙였으므로 ${alias}.${found?.name ?? col.text}로 써야 합니다` }
      }
      if (sides.some((s) => startsWithName(qualifier, callName(s)))) return null
      return { problem: `${qualifier.text}라는 테이블이나 별칭이 없습니다 (${sides.map(callName).join(', ')} 중에서 쓰세요)` }
    }
    const found = findByName(sides[side].slot.table.columns, col)
    if (found) return { side, column: found.name }
    if (sides[side].slot.table.columns.some((c) => startsWithName(col, c.name))) return null
    return { problem: `${sides[side].slot.table.name}에 ${col.text} 컬럼이 없습니다` }
  }
  const hits = sides.map((s, side) => ({ side, found: findByName(s.slot.table.columns, col) })).filter((h) => h.found)
  if (hits.length >= 2) return { ambiguous: hits[0].found!.name }
  if (hits.length === 1) return { side: hits[0].side, column: hits[0].found!.name }
  const typing = sides.some((s) => startsWithName(col, callName(s)) || s.slot.table.columns.some((c) => startsWithName(col, c.name)))
  if (typing) return null
  return { problem: `${col.text} 컬럼이 ${sides.length === 2 ? '두 테이블 어디에도' : '어느 테이블에도'} 없습니다` }
}

/** 맨 바깥 AND로 조건을 나눈다(BETWEEN … AND …의 AND는 나누지 않는다). OR가 있으면 null. */
function splitAnd(ct: Tok[]): Tok[][] | null {
  if (ct.some((t) => word(t) === 'OR')) return null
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
  return terms
}

const isPlusMark = (doc: string, t: Tok | undefined) => !!t && t.type === 'parens' && t.closed && doc.slice(t.from + 1, t.to - 1).trim() === '+'
const PLUS_TEXT = /\(\s*\+\s*\)/g

/**
 * 쉼표로 이은 테이블과 WHERE의 오라클 (+) 표기를 바깥 조인으로 읽는다.
 * (+)가 붙은 쪽이 짝이 없어도 되는(NULL로 채워지는) 테이블이다. 그 테이블에 (+)를 붙인 조건은 모두 짝 조건이 된다.
 * 읽을 수 있으면 조인을 바꾸고 WHERE에 남는 조건을 돌려준다. 읽을 수 없는 모양이면 null.
 */
function readPlusJoins(doc: string, ct: Tok[], scope: Scoped[], joins: JoinShape[]): { rest: string | null } | null {
  const terms = splitAnd(ct)
  if (!terms || terms.some((t) => t.length === 0)) return null
  if (scope.length !== joins.length + 1) return null
  const byJoin = new Map<number, { kind: JoinKind; terms: Tok[][] }>()
  const rest: Tok[][] = []
  for (const term of terms) {
    const marked = new Set<number>()
    for (let k = 0; k < term.length; k++) {
      if (!isPlusMark(doc, term[k])) continue
      const r = resolveColumn(term[k - 1], scope)
      if (!r || !('side' in r)) return null
      marked.add(r.side)
    }
    if (marked.size === 0) {
      rest.push(term)
      continue
    }
    if (marked.size > 1) return null
    const side = [...marked][0]
    // 뒤 테이블에 (+): 그 테이블을 잇는 조인이 LEFT. 맨 앞 테이블에 (+): 테이블이 둘일 때만 RIGHT.
    const at = side > 0 ? side - 1 : joins.length === 1 ? 0 : -1
    if (at < 0 || joins[at].how !== 'COMMA') return null
    const kind: JoinKind = side > 0 ? 'LEFT' : 'RIGHT'
    const g = byJoin.get(at) ?? { kind, terms: [] }
    if (g.kind !== kind) return null
    g.terms.push(term)
    byJoin.set(at, g)
  }
  if (byJoin.size === 0) return null
  for (const [at, g] of byJoin) {
    const j = joins[at]
    const cond = g.terms.map((t) => sliceText(doc, t).replace(PLUS_TEXT, '').replace(/\s+/g, ' ').trim()).join(' AND ')
    const clean = g.terms.length === 1 ? g.terms[0].filter((t) => !isPlusMark(doc, t)) : []
    const r = clean.length ? readOn(doc, clean, scope.slice(0, at + 1), scope[at + 1]) : null
    j.how = 'PLUS'
    j.kind = g.kind
    j.cross = false
    j.cond = cond
    j.on = r?.on ?? null
    j.issue = r?.issue ?? null
  }
  return { rest: rest.length ? rest.map((t) => sliceText(doc, t)).join(' AND ') : null }
}

type OnRead = { on: JoinShape['on']; cond: string | null; note: string | null; issue: string | null }

/**
 * ON 조건을 읽는다. 쓴 그대로를 DB에 보낼 조건(cond)으로 두고, 한정자를 붙인 이름은 테이블·컬럼이 맞는지 본다.
 * 컬럼 하나끼리 =로 이은 조건이면 두 컬럼을 강조할 수 있게 준다.
 */
function readOn(doc: string, ct: Tok[], scope: Scoped[], joined: Scoped): OnRead {
  const none: OnRead = { on: null, cond: null, note: null, issue: null }
  if (ct.length === 0) return none
  const sides = [...scope, joined]
  for (let k = 0; k < ct.length; k++) {
    const t = ct[k]
    if (t.type !== 'name' || t.parts.length < 2 || ct[k + 1]?.type === 'parens') continue
    const r = resolveColumn(t, sides)
    if (!r) return none
    if ('problem' in r) return { ...none, issue: r.problem }
  }
  if (!looksComplete(ct)) return none
  const text = sliceText(doc, ct)
  const blocked = blockedWord(text)
  if (blocked) return { ...none, note: `데이터를 바꿀 수 있는 조건(${blocked})은 입력 중에 미리 실행하지 않습니다` }
  let on: JoinShape['on'] = null
  if (ct.length === 3 && ct[1].type === 'op' && ct[1].text === '=') {
    const ends = [ct[0], ct[2]].map((t) => (t.type === 'name' && word(t) === null ? resolveColumn(t, sides) : 'value' as const))
    for (const r of ends) {
      if (r && r !== 'value' && 'ambiguous' in r) {
        return { ...none, note: `${r.ambiguous} 컬럼이 여러 테이블에 있어 앞에 테이블 이름이나 별칭을 붙여야 합니다` }
      }
      if (r && r !== 'value' && 'problem' in r) return { ...none, issue: r.problem }
      if (r === null) return none
    }
    const [a, b] = ends
    if (a !== 'value' && b !== 'value' && a && b && 'side' in a && 'side' in b) {
      const last = sides.length - 1
      if (a.side === last && b.side !== last) on = { left: b.column, right: a.column }
      else if (b.side === last && a.side !== last) on = { left: a.column, right: b.column }
    }
  }
  return { on, cond: text, note: null, issue: null }
}

/** USING (컬럼, …)이나 NATURAL의 공통 컬럼을 같은 뜻의 = 조건으로 바꾼다. */
function usingCond(names: NamePart[], scope: Scoped[], joined: Scoped): { cond: string | null; using: JoinShape['using']; issue: string | null } {
  const conds: string[] = []
  const using: JoinShape['using'] = []
  for (const n of names) {
    const right = findByName(joined.slot.table.columns, n)
    if (!right) return { cond: null, using: [], issue: `${joined.slot.table.name}에 ${n.text} 컬럼이 없습니다` }
    const lefts = scope
      .map((s) => ({ s, col: findByName(s.slot.table.columns, n) }))
      .filter((x): x is { s: Scoped; col: { name: string; type: string } } => !!x.col)
      .map((x) => `${refName(x.s)}.${ident(x.col.name)}`)
    if (lefts.length === 0) return { cond: null, using: [], issue: `${n.text} 컬럼이 앞 테이블에 없습니다` }
    const leftRef = lefts.length === 1 ? lefts[0] : `COALESCE(${lefts.join(', ')})`
    const rightRef = `${refName(joined)}.${ident(right.name)}`
    conds.push(`${leftRef} = ${rightRef}`)
    using.push({ name: right.name, expr: `COALESCE(${[...lefts, rightRef].join(', ')})` })
  }
  return { cond: conds.join(' AND '), using, issue: null }
}

const wordAt = (ts: Tok[], i: number) => {
  const t = ts[i]
  return t?.type === 'name' && t.parts.length === 1 ? t.parts[0].text.toUpperCase() : null
}

/** WITH 이름 [(컬럼…)] AS (SELECT …)[, …]를 읽는다. 아직 다 쓰지 않았으면 null. next는 본문 SELECT 위치. */
function readWith(ts: Tok[]): { names: string[]; next: number } | null {
  let k = 1
  if (wordAt(ts, k) === 'RECURSIVE') k++
  const names: string[] = []
  for (;;) {
    const n = ts[k]
    if (!isName(n) || n.parts.length !== 1 || n.open) return null
    let m = k + 1
    if (ts[m]?.type === 'parens' && wordAt(ts, m + 1) === 'AS') m++
    if (wordAt(ts, m) !== 'AS') return null
    const body = ts[m + 1]
    if (body?.type !== 'parens' || !body.closed) return null
    names.push(n.parts[0].text)
    k = m + 2
    if (isComma(ts[k])) {
      k++
      continue
    }
    return k < ts.length ? { names, next: k } : null
  }
}

/** FROM 없는 SELECT에서 컬럼이 아닌 단어(키워드·값·인자 없는 함수) */
const NO_FROM_WORDS = new Set([
  'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'AND', 'OR', 'NOT', 'IS', 'NULL', 'IN', 'BETWEEN', 'LIKE', 'ESCAPE', 'TRUE', 'FALSE',
  'SYSDATE', 'SYSTIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIMESTAMP', 'CURRENT_TIME', 'LOCALTIMESTAMP', 'LOCALTIME', 'USER',
  'CURRENT_USER', 'INTERVAL', 'DATE', 'TIMESTAMP', 'DAY', 'MONTH', 'YEAR', 'HOUR', 'MINUTE', 'SECOND', 'TO', 'AS', 'DISTINCT',
])

/** 식에 컬럼으로 읽힐 이름이 없는지(문자열·서브쿼리 속은 보지 않는다. 이름 뒤에 (가 오면 함수) */
function constantOnly(code: string): boolean {
  const text = code.replace(/'(?:[^']|'')*'?/g, "''")
  if (text.includes('"')) return false
  for (const m of text.matchAll(/(?<![\w.$#])[A-Za-z_][A-Za-z0-9_$#]*/g)) {
    const after = text.slice((m.index ?? 0) + m[0].length).trimStart()
    if (after.startsWith('(')) continue
    if (!NO_FROM_WORDS.has(m[0].toUpperCase())) return false
  }
  return true
}

/** 문장 전체를 최종 결과로 실행할 수 있는지. FROM 뒤에 무언가 있어야 하고 끝이 쓰는 중이 아니어야 한다. */
/** SELECT 말고도 행을 돌려주는 조회의 첫 단어 */
const QUERY_STARTS = new Set(['VALUES', 'PIVOT', 'UNPIVOT', 'FROM'])
const QUERY_PENDING = new Set(['ON', 'USING', 'INTO', 'NAME', 'VALUE', 'IN', 'FOR', 'PIVOT', 'UNPIVOT', 'VALUES', 'FROM', 'SELECT', 'BY', 'AS', 'JOIN'])

/** PIVOT·VALUES·FROM으로 시작하거나 괄호로 감싼 SELECT면 최종 결과를 묻는 모양. 아니면 null. */
function readQuery(doc: string, ts: Tok[], withText: string | null): QueryShape | null {
  const first = ts[0]
  const w = wordAt(ts, 0)
  const paren = !!first && first.type === 'parens' && subqueryText(doc, first) !== null
  if (!paren && !(w && QUERY_STARTS.has(w))) return null
  const sql = sliceText(doc, ts)
  const last = ts[ts.length - 1]
  const lastWord = last ? (word(last) ?? plainWord(last)) : null
  const complete = (ts.length > 1 || (paren && first.type === 'parens' && first.closed)) && looksComplete(ts) &&
    !(lastWord && (CLAUSE_END.has(lastWord) || QUERY_PENDING.has(lastWord)))
  return { state: 'query', keyword: paren ? 'SELECT' : (w as string), with: withText, result: { sql, complete, blocked: blockedWord(sql) } }
}

function readResult(doc: string, ts: Tok[]): ResultShape {
  const sql = sliceText(doc, ts)
  const fromAt = ts.findIndex((_, k) => wordAt(ts, k) === 'FROM')
  const last = ts[ts.length - 1]
  const lastWord = last ? (word(last) ?? plainWord(last)) : null
  const complete =
    ts.length > 1 &&
    fromAt > 1 &&
    fromAt < ts.length - 1 &&
    looksComplete(ts) &&
    !(lastWord && (CLAUSE_END.has(lastWord) || ['BY', 'JOIN', 'ON', 'USING', 'AS', 'SELECT', 'FROM', 'DISTINCT'].includes(lastWord)))
  const out: ResultShape = { sql, complete, blocked: blockedWord(sql) }
  const t = fromAt > 0 ? ts[fromAt + 1] : undefined
  if (ts.length && t && isName(t) && t.parts.length === 1 && doc.slice(ts[0].from, ts[ts.length - 1].to) === sql) {
    const next = ts[fromAt + 2]
    const alias = !!next && (word(next) === 'AS' || isName(next))
    out.head = { start: t.from - ts[0].from, end: t.to - ts[0].from, alias }
  }
  return out
}

const SET_WORDS = new Set(['UNION', 'INTERSECT', 'MINUS', 'EXCEPT'])

/** 맨 바깥의 집합 연산으로 이은 SELECT들. 하나뿐이면 null. */
function readSetOp(doc: string, ts: Tok[], withText: string | null): QueryShape | null {
  const cuts: { at: number; op: string; len: number }[] = []
  for (let i = 0; i < ts.length; i++) {
    const w = wordAt(ts, i)
    if (!w || !SET_WORDS.has(w)) continue
    const next = wordAt(ts, i + 1)
    const extra = next === 'ALL' || next === 'DISTINCT' ? 1 : 0
    cuts.push({ at: i, op: extra ? `${w} ${next}` : w, len: 1 + extra })
  }
  if (cuts.length === 0) return null
  const pieces: Tok[][] = []
  let from = 0
  for (const c of cuts) {
    pieces.push(ts.slice(from, c.at))
    from = c.at + c.len
  }
  pieces.push(ts.slice(from))
  // 마지막 가지 뒤의 ORDER BY·FETCH 등은 전체 결과에 걸린다.
  const last = pieces[pieces.length - 1]
  const tail = last.findIndex((_, k) => {
    const w = wordAt(last, k)
    return (w === 'ORDER' && wordAt(last, k + 1) === 'BY') || w === 'FETCH' || w === 'OFFSET' || w === 'LIMIT'
  })
  if (tail >= 0) pieces[pieces.length - 1] = last.slice(0, tail)
  const branches: SetBranch[] = pieces.map((p) => {
    const sql = p.length ? sliceText(doc, p) : ''
    const fromAt = p.findIndex((_, k) => wordAt(p, k) === 'FROM')
    const complete =
      p.length > 0 && wordAt(p, 0) === 'SELECT' && looksComplete(p) &&
      // FROM 없이 값·함수만 고른 가지(SELECT 99)도 완성된 가지다
      (fromAt > 1 ? fromAt < p.length - 1 : fromAt < 0 && p.length > 1 && readSelectItems(doc, p.slice(1)).every((it) => it.ts.length > 0 && constantOnly(it.code)))
    return { sql, complete }
  })
  const whole = sliceText(doc, ts)
  const blocked = blockedWord(whole)
  const complete = branches.every((b) => b.complete) && looksComplete(ts)
  return {
    state: 'setop',
    with: withText,
    branches,
    ops: cuts.map((c) => c.op),
    whole,
    result: { sql: whole, complete, blocked },
    complete,
    blocked,
    note: null,
  }
}

/**
 * 지금까지 쓴 SQL에서 커서가 있는 문장의 FROM/JOIN 구조를 읽는다. 쓰다 만 상태도 읽는다.
 * derived: 인라인 뷰(FROM 속 서브쿼리)의 컬럼을 DB가 알려 줬으면 그것.
 */
export function readShape(doc: string, cursor: number, tables: TableInfo[], derived: DerivedColumns = NO_DERIVED): QueryShape {
  const statement = statementAt(doc, cursor)
  if (!statement) return { state: 'empty' }
  let ts = tokens(doc, statement).filter((t) => !(t.type === 'punct' && t.text === ';'))
  if (ts.length === 0) return { state: 'empty' }
  let firstWord = wordAt(ts, 0)
  let withText: string | null = null
  const ctes = new Set<string>()
  const noneSelect = (note: string | null): QueryShape => ({
    state: 'select', with: null, result: null, base: { kind: 'none' }, baseCall: null, prior: [], join: null, where: null, order: null,
    picked: null, group: null, output: null, distinct: false, limit: null, note,
  })
  if (firstWord === 'WITH') {
    const read = readWith(ts)
    if (!read) return noneSelect('WITH 이름 AS (SELECT …) 다음에 SELECT를 쓰면 여기에 나타납니다')
    withText = doc.slice(ts[0].from, ts[read.next - 1].to)
    for (const n of read.names) ctes.add(n)
    const blocked = blockedWord(withText)
    if (blocked) return noneSelect(`데이터를 바꿀 수 있는 단어(${blocked})가 있는 WITH는 입력 중에 미리 실행하지 않습니다`)
    ts = ts.slice(read.next)
    firstWord = wordAt(ts, 0)
    const q = readQuery(doc, ts, withText)
    if (q) return q
    if (firstWord !== 'SELECT') return noneSelect(firstWord ? `WITH 뒤에는 SELECT 같은 조회가 와야 합니다(${firstWord}는 DB가 오류를 냅니다)` : 'WITH 다음에 SELECT를 쓰면 여기에 나타납니다')
  }
  if (!withText) {
    const q = readQuery(doc, ts, null)
    if (q) return q
  }
  const statementText = () => stripComments(doc.slice(ts[0].from, ts[ts.length - 1].to))
  if (!withText && firstWord === 'INSERT' && ['ALL', 'FIRST'].includes(word(ts[1]) ?? plainWord(ts[1]) ?? '')) {
    const multi = readInsertMulti(statementText(), tables, blockedWord)
    if (multi) return multi
  }
  if (!withText && firstWord === 'MERGE') {
    const merge = readMerge(statementText(), tables, blockedWord)
    if (merge) return merge
  }
  if (firstWord === 'INSERT' || firstWord === 'UPDATE' || firstWord === 'DELETE') {
    return readDml(doc, ts, tables, firstWord) ?? { state: 'other', keyword: firstWord }
  }
  if (firstWord !== 'SELECT' && !withText) {
    const ddl = readDdl(statementText(), tables, blockedWord)
    if (ddl) return ddl
  }
  if (firstWord !== 'SELECT') return firstWord ? { state: 'other', keyword: firstWord } : { state: 'empty' }

  // UNION·INTERSECT·MINUS·EXCEPT로 이었으면 가지마다 따로, 전체는 쓴 그대로 DB에 묻는다.
  const setop = readSetOp(doc, ts, withText)
  if (setop) return setop

  const ctx: FromCtx = { derived, withText, ctes }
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
  if (fromIdx < 0) {
    // FROM 없이 값·함수만 고른 SELECT(SELECT 1 + 1)는 그대로 실행할 수 있는 문장이다(DB가 판정한다).
    // 컬럼 이름 같은 것이 있으면 아직 FROM을 쓰는 중으로 본다.
    const items = readSelectItems(doc, ts.slice(1))
    if (items.length > 0 && items.every((it) => it.ts.length > 0 && constantOnly(it.code)) && looksComplete(ts)) {
      const sql = sliceText(doc, ts)
      return { state: 'query', keyword: 'SELECT', with: withText, result: { sql, complete: true, blocked: blockedWord(sql) } }
    }
    return { state: 'empty' }
  }

  const baseRead = readTable(doc, ts, fromIdx + 1, tables, ctx, true)
  noteOnce(baseRead.note)
  const base = baseRead.slot
  let i = baseRead.next

  // 조인을 차례로 읽는다. 쉼표도 조건 없는 조인(모든 조합)이다.
  const joins: JoinShape[] = []
  const scope: Scoped[] = base.kind === 'table' ? [{ slot: base, call: baseRead.call }] : []
  while (i < ts.length && base.kind !== 'none') {
    let how: JoinHow
    let kind: JoinKind = 'INNER'
    let next: number
    if (isComma(ts[i])) {
      how = 'COMMA'
      next = i + 1
    } else {
      const start = readJoinStart(ts, i)
      if (!start) break
      how = start.how
      kind = start.kind
      next = start.next
    }
    const tableRead = readTable(doc, ts, next, tables, ctx, true)
    noteOnce(tableRead.note)
    i = tableRead.next
    const slot = tableRead.slot
    const j: JoinShape = { kind, how, table: slot, call: tableRead.call, on: null, cond: null, cross: how === 'CROSS' || how === 'COMMA', using: [], issue: null }
    // 앞의 테이블을 모두 알아야 조건의 이름을 맞춰 볼 수 있다.
    const known = slot.kind === 'table' && scope.length === joins.length + 1
    const joined: Scoped | null = slot.kind === 'table' ? { slot, call: tableRead.call } : null
    if (how === 'ON' && word(ts[i]) === 'USING') {
      j.how = 'USING'
      const p = ts[i + 1]
      i += p?.type === 'parens' ? 2 : 1
      if (known && joined && p?.type === 'parens' && p.closed) {
        const names = splitList(parensInner(doc, p))
        if (names.length > 0 && names.every((n) => n !== '')) {
          const r = usingCond(names.map(part), scope, joined)
          j.cond = r.cond
          j.using = r.using
          j.issue = r.issue
        }
      }
    } else if (how === 'ON' && word(ts[i]) === 'ON') {
      let end = i + 1
      while (end < ts.length && !isJoinWord(ts[end]) && !isComma(ts[end]) && !CLAUSE_END.has(word(ts[end]) ?? plainWord(ts[end]) ?? '')) end++
      if (known && joined) {
        const r = readOn(doc, ts.slice(i + 1, end), scope, joined)
        j.on = r.on
        j.cond = r.cond
        j.issue = r.issue
        noteOnce(r.note)
      }
      i = end
    } else if (how === 'NATURAL' && known && joined) {
      const common = joined.slot.table.columns.filter((c) => scope.some((sc) => sc.slot.table.columns.some((x) => x.name === c.name)))
      if (common.length === 0) {
        j.cross = true
      } else {
        const r = usingCond(common.map((c) => ({ text: c.name, quoted: true })), scope, joined)
        j.cond = r.cond
        j.using = r.using
      }
    }
    joins.push(j)
    if (joined) scope.push(joined)
  }
  const join: JoinShape | null = joins.length > 0 ? joins[joins.length - 1] : null
  const prior = joins.slice(0, -1)
  const joinCall = join?.call ?? null

  let where: WhereShape | null = null
  let whereCt: Tok[] = []
  let limit: LimitShape | null = null
  let order: OrderShape | null = null
  let orderDeferred: { at: number; n: number }[] = []
  let groupRead: { keys: string[]; sets: GroupShape['sets']; complete: boolean; text: string } | null = null
  let having: GroupShape['having'] = null
  let startCt: Tok[] | null = null
  let connectCt: Tok[] | null = null
  let nocycle = false
  let pivot: PivotShape | null = null
  const selectItems = readSelectItems(doc, ts.slice(1, fromIdx))
  for (; i < ts.length; i++) {
    if (readJoinStart(ts, i)) {
      noteOnce('JOIN은 WHERE보다 앞에 써야 합니다. 이 순서로는 DB가 오류를 냅니다')
      break
    }
    const w = word(ts[i])
    if (w === 'WHERE' && !where) {
      let end = i + 1
      // WHERE 뒤에 JOIN을 쓰면 거기서 끊어, 순서가 틀렸다고 알린다.
      while (end < ts.length && !CLAUSE_END.has(word(ts[end]) ?? plainWord(ts[end]) ?? '') && !readJoinStart(ts, end)) end++
      const ct = ts.slice(i + 1, end)
      const text = ct.length ? stripComments(doc.slice(ct[0].from, ct[ct.length - 1].to)).trim() : ''
      const plain = text.replace(/'(?:[^']|'')*'?|"(?:[^"]|"")*"?/g, ' ')
      where = {
        text,
        complete: looksComplete(ct),
        blocked: blockedWord(text),
        unsupported: /\(\s*\+\s*\)/.test(plain)
          ? '(+)로 쓴 오라클 바깥 조인은 DB가 실행한 최종 결과 표로 보여 줍니다. LEFT JOIN … ON으로 쓰면 짝 그림도 보입니다'
          : null,
        baseCall: baseRead.call,
        joinCall,
        subqueries: readSubqueries(doc, ct, scope, tables),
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
    if (w === 'GROUP' && word(ts[i + 1]) === 'BY' && !groupRead) {
      let end = i + 2
      while (end < ts.length && !CLAUSE_END.has(word(ts[end]) ?? '')) end++
      const ct = ts.slice(i + 2, end)
      const items = ct.length ? splitTop(ct) : []
      // ROLLUP(…)·CUBE(…)·GROUPING SETS(…) 속의 식도 기준(keys)으로 모은다. 소계 행은 DB가 만든다.
      let kind: 'ROLLUP' | 'CUBE' | 'GROUPING SETS' | null = null
      const keys: string[] = []
      const keyOf = (k: string) => {
        const at = keys.findIndex((x) => x.toUpperCase() === k.toUpperCase())
        if (at >= 0) return at
        keys.push(k)
        return keys.length - 1
      }
      // 항목마다 고를 수 있는 묶음들. 전체 묶음은 항목들의 묶음을 하나씩 골라 합친 모든 경우다.
      const factors: number[][][] = []
      for (const it of items) {
        const head = wordAt(it, 0) ?? plainWord(it[0])
        const k = head === 'ROLLUP' || head === 'CUBE' ? head : head === 'GROUPING' && plainWord(it[1]) === 'SETS' ? 'GROUPING SETS' : null
        const p = it[it.length - 1]
        if (k && p?.type === 'parens') {
          kind ??= k
          const elems = splitList(parensInner(doc, p)).filter((e) => e !== '')
          if (k === 'GROUPING SETS') {
            factors.push(elems.map((e) => (/^\(([\s\S]*)\)$/.test(e) ? splitList(e.slice(1, -1)).filter((x) => x !== '').map(keyOf) : [keyOf(e)])))
          } else {
            const idx = elems.map(keyOf)
            factors.push(k === 'ROLLUP' ? idx.map((_, n) => idx.slice(0, idx.length - n)).concat([[]]) : subsets(idx))
          }
        } else if (it.length > 0) {
          factors.push([[keyOf(sliceText(doc, it))]])
        }
      }
      const sets: GroupShape['sets'] = kind
        ? {
            kind,
            text: sliceText(doc, ct),
            groups: factors.reduce<number[][]>((acc, f) => acc.flatMap((a) => f.map((b) => [...new Set([...a, ...b])])), [[]]),
          }
        : null
      groupRead = {
        keys,
        sets,
        complete: looksComplete(ct) && items.length > 0 && items.every((it) => it.length > 0),
        text: sliceText(doc, ct),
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
      const read = readOrder(doc, ts.slice(i + 2, end), selectItems, baseRead.call, joinCall)
      order = read.order
      orderDeferred = read.deferred
      i = end - 1
      continue
    }
    const pw = plainWord(ts[i])
    if ((pw === 'PIVOT' || pw === 'UNPIVOT') && !pivot) {
      let k = i + 1
      if (plainWord(ts[k]) === 'INCLUDE' || plainWord(ts[k]) === 'EXCLUDE') k += 2
      const p = ts[k]
      if (p?.type === 'parens' && p.closed) {
        const m = /^\s*([\s\S]*?)\s+FOR\s+([\s\S]+?)\s+IN\s*\(([\s\S]*)\)\s*$/i.exec(stripComments(parensInner(doc, p)))
        if (m) pivot = { kind: pw, aggregate: m[1].trim(), column: m[2].trim(), values: m[3].trim() }
      }
      i = k
      continue
    }
    if ((w === 'START' && word(ts[i + 1]) === 'WITH') || (w === 'CONNECT' && word(ts[i + 1]) === 'BY')) {
      let begin = i + 2
      if (w === 'CONNECT' && plainWord(ts[begin]) === 'NOCYCLE') {
        nocycle = true
        begin++
      }
      let end = begin
      while (end < ts.length && !CLAUSE_END.has(word(ts[end]) ?? plainWord(ts[end]) ?? '')) end++
      const ct = ts.slice(begin, end)
      if (w === 'START') startCt = ct
      else connectCt = ct
      i = end - 1
      continue
    }
    if (w && ROW_CLAUSES[w]) noteOnce(later(ROW_CLAUSES[w]))
  }
  let hierarchy: HierarchyShape | null = null
  if (startCt || connectCt) {
    const start = startCt ? sliceText(doc, startCt) : null
    const connect = connectCt ? sliceText(doc, connectCt) : null
    const k = distinctWord ? 2 : 1
    const list = ts.slice(k, fromIdx)
    const star = list.length === 1 && list[0].type === 'op' && list[0].text === '*'
    const ref = baseRead.call ?? (base.kind === 'table' ? base.table.name : null)
    const listText = star ? (ref ? `${ref}.*` : null) : sliceText(doc, list)
    hierarchy = {
      start,
      connect,
      nocycle,
      complete: !!connectCt && looksComplete(connectCt) && (!startCt || looksComplete(startCt)),
      blocked: blockedWord(`${start ?? ''} ${connect ?? ''}`),
      sql: listText === null ? null : `${sliceText(doc, ts.slice(0, k))} LEVEL AS "SQLP_LEVEL", ${listText} ${sliceText(doc, ts.slice(fromIdx))}`,
    }
  }
  // 오라클 (+) 표기: 쉼표 조인을 바깥 조인으로 바꿔 짝 그림을 그린다.
  if (where && where.complete && where.unsupported && joins.some((j) => j.how === 'COMMA')) {
    const r = readPlusJoins(doc, whereCt, scope, joins)
    if (r) {
      where = r.rest ? { ...where, text: r.rest, blocked: blockedWord(r.rest), unsupported: null } : null
    }
  }
  const aggregates = selectItems.filter(isAggregate).map((it) => it.expr)
  let group: GroupShape | null = null
  if (groupRead) {
    group = {
      keys: groupRead.keys,
      sets: groupRead.sets,
      aggregates,
      having,
      complete: groupRead.complete,
      blocked: blockedWord(groupRead.text),
      implicit: false,
      call: baseRead.call,
      joinCall,
    }
  } else if (aggregates.length > 0) {
    group = { keys: [], sets: null, aggregates, having, complete: true, blocked: null, implicit: true, call: baseRead.call, joinCall }
  } else if (having) {
    // SELECT에 집계가 없어도 HAVING이 있으면 모든 행이 한 그룹이 되고, HAVING이 그 그룹을 남길지 정한다.
    group = { keys: [], sets: null, aggregates: [], having, complete: true, blocked: null, implicit: true, call: baseRead.call, joinCall }
  }
  let distinct = distinctWord
  const distinctOverGroup = distinct && !!group
  if (distinctOverGroup) distinct = false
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
  // 그룹으로 접은 뒤에 자른다. DISTINCT만 쓴 경우도 중복을 뺀 결과를 자르므로 그룹 요청에 함께 보낸다.
  if (limit && group) {
    group = { ...group, limit }
    limit = null
  }
  const merged = joins.flatMap((j) => j.using)
  let output = readOutput(doc, ts.slice(distinctWord ? 2 : 1, fromIdx), selectItems, scope, merged, baseRead.call, joinCall, scope.length === joins.length + 1)
  if (order) order = resolvePositions(order, orderDeferred, output)
  if (group && output) {
    if (distinctOverGroup) group = { ...group, distinctOn: output.items.filter((it) => !/\bOVER\s*\(/i.test(it.expr)).map((it) => it.expr) }
    const windows = output.items.filter((it) => /\bOVER\s*\(/i.test(it.expr)).map((it) => ({ label: it.label, expr: it.expr }))
    if (windows.length) group = { ...group, windows }
  }
  const picked = pick(selectItems, base, prior.map((p) => p.table), join?.table ?? null)
  // USING·NATURAL로 합친 컬럼은 한정자 없이 쓸 수 있다. DB에 보낼 식에서는 같은 뜻의 COALESCE(…)로 바꾼다.
  if (merged.length > 0) {
    const sub = (text: string) => substituteMerged(text, merged)
    if (where) where = { ...where, text: sub(where.text) }
    if (order) order = { ...order, items: order.items.map((it) => ({ ...it, expr: sub(it.expr) })) }
    if (group) {
      group = {
        ...group,
        keys: group.keys.map(sub),
        aggregates: group.aggregates.map(sub),
        having: group.having ? { ...group.having, text: sub(group.having.text) } : null,
      }
    }
    if (output) output = { ...output, items: output.items.map((it) => ({ ...it, expr: sub(it.expr) })) }
  }
  const result = readResult(doc, ts)
  return { state: 'select', with: withText, result, base, baseCall: baseRead.call, prior, join, where, order, picked, group, output, distinct, limit, note, hierarchy, pivot }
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
  if (plainWord(ts[i]) === 'PERCENT') {
    limit.percent = true
    i++
  }
  if (!rowsWord()) return incomplete()
  if (plainWord(ts[i]) === 'ONLY') {
    i++
    return out()
  }
  if (word(ts[i]) === 'WITH' && plainWord(ts[i + 1]) === 'TIES') {
    limit.ties = true
    i += 2
    return out()
  }
  return incomplete()
}

const ROWNUM_SHAPES = '이 모양의 ROWNUM 조건은 DB가 실행한 최종 결과 표로 보여 줍니다(ROWNUM <= n, < n, = 1은 자르는 곳까지 그립니다)'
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

/** 테이블 뒤에 와도 별칭이 아닌 단어(뒤에 붙는 절) */
const TABLE_NOT_ALIAS = new Set(['PIVOT', 'UNPIVOT', 'MATCH_RECOGNIZE', 'SAMPLE', 'TABLESAMPLE', 'CONNECT', 'START', 'MODEL', 'PARTITION'])

/** 따옴표가 필요 없는 이름(대문자로 시작하는 보통 이름)인지 */
const plainIdent = (name: string) => /^[A-Z][A-Z0-9_$#]*$/.test(name)
const ident = (name: string) => (plainIdent(name) ? name : `"${name.replace(/"/g, '""')}"`)

/**
 * SELECT 목록을 결과 컬럼으로 읽는다. *와 별칭.*는 컬럼으로 펼친다.
 * USING·NATURAL로 합친 컬럼은 *에서 맨 앞에 한 번만 나온다(오라클과 같은 순서).
 */
function readOutput(
  doc: string,
  listTs: Tok[],
  items: SelectItem[],
  sides: Scoped[],
  merged: JoinShape['using'],
  baseCall: string | null,
  joinCall: string | null,
  /** FROM의 모든 자리가 컬럼을 아는 테이블인지 */
  allKnown = true,
): OutputShape | null {
  if (items.length === 0) return null
  let expanded = true
  const qualify = sides.length > 1
  const mergedNames = new Set(merged.map((m) => m.name))
  const expand = (side: Scoped, qualified: boolean, skipMerged: boolean) =>
    side.slot.table.columns
      .filter((c) => !(skipMerged && mergedNames.has(c.name)))
      .map((c) => ({
        expr: qualified ? `${refName(side)}.${ident(c.name)}` : ident(c.name),
        label: c.name,
        computed: false,
      }))
  const out: OutputItem[] = []
  for (const it of items) {
    const only = it.ts
    if (only.length === 1 && only[0].type === 'op' && only[0].text === '*') {
      const seen = new Set<string>()
      for (const m of merged) {
        if (seen.has(m.name)) continue
        seen.add(m.name)
        out.push({ expr: m.expr, label: m.name, computed: false })
      }
      for (const s of sides) out.push(...expand(s, qualify, merged.length > 0))
      if (!allKnown) expanded = false
      continue
    }
    if (only.length === 2 && only[0].type === 'name' && only[0].open && only[1].type === 'op' && only[1].text === '*') {
      const q = only[0].parts[only[0].parts.length - 1]
      const side = sides.find((s) => sameName(q, callName(s)))
      if (side) out.push(...expand(side, true, false))
      else expanded = false
      continue
    }
    const plain = only.length === 1 && only[0].type === 'name' && !only[0].open && word(only[0]) === null
    const name = plain ? (only[0] as Extract<Tok, { type: 'name' }>).parts.at(-1)!.text : null
    out.push({ expr: it.expr, label: it.alias ?? name ?? it.expr, computed: !plain })
  }
  const text = sliceText(doc, listTs)
  const pieces = splitTop(listTs)
  const code = items.map((it) => it.code).join(', ')
  const unsupported = /\bROWNUM\b/i.test(code)
    ? 'ROWNUM 컬럼은 DB가 실행한 최종 결과 표에서 값을 보여 줍니다'
    : /\bOVER\s+(?!\()[\p{L}_"]/iu.test(code)
      ? 'WINDOW로 이름 붙인 분석 함수는 DB가 실행한 최종 결과 표에서 값을 보여 줍니다'
      : null
  let window: WindowShape | null = null
  for (const [n, it] of items.entries()) {
    const w = readWindow(doc, it.ts)
    if (w) {
      window = { ...w, label: out.length === items.length ? out[n].label : (it.alias ?? it.expr) }
      break
    }
  }
  return {
    items: out,
    complete: looksComplete(listTs) && pieces.every((p) => p.length > 0),
    blocked: blockedWord(text),
    unsupported,
    call: baseCall,
    joinCall,
    scalarSubquery: items.some((it) => it.ts.some((t) => subqueryText(doc, t) !== null)),
    window,
    expanded,
  }
}

/** CUBE의 묶음: 모든 부분집합(전체부터, 빈 묶음은 마지막) */
function subsets(idx: number[]): number[][] {
  const n = Math.min(idx.length, 6)
  const out: number[][] = []
  for (let mask = (1 << n) - 1; mask >= 0; mask--) out.push(idx.filter((_, i) => i < n && mask & (1 << (n - 1 - i))))
  return out.sort((a, b) => b.length - a.length)
}

/** 괄호 밖(깊이 0)에서 단어가 시작하는 곳. 문자열 속은 건너뛴다. */
function topLevelWord(text: string, re: RegExp): number {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < text.length && !(text[j] === c && text[j + 1] !== c)) j += text[j] === c ? 2 : 1
      i = j
      continue
    }
    if (c === '(') depth++
    else if (c === ')') depth--
    else if (depth === 0 && (i === 0 || /\s/.test(text[i - 1]))) {
      const m = re.exec(text.slice(i))
      if (m && m.index === 0) return i
    }
  }
  return -1
}

/** ORDER BY 목록 한 항목: 식 [ASC|DESC] [NULLS FIRST|LAST] */
function orderItemOf(text: string): OrderItem {
  let expr = text.trim()
  let nulls: OrderItem['nulls'] = null
  let dir: OrderItem['dir'] = null
  const n = /\s+NULLS\s+(FIRST|LAST)\s*$/i.exec(expr)
  if (n) {
    nulls = n[1].toUpperCase() as 'FIRST' | 'LAST'
    expr = expr.slice(0, n.index)
  }
  const d = /\s+(ASC|DESC)\s*$/i.exec(expr)
  if (d) {
    dir = d[1].toUpperCase() as 'ASC' | 'DESC'
    expr = expr.slice(0, d.index)
  }
  return { expr: expr.trim(), dir, nulls }
}

/** SELECT 항목이 분석 함수(이름(…) OVER (…))면 그 창을 읽는다. */
function readWindow(doc: string, ts: Tok[]): Omit<WindowShape, 'label'> | null {
  const k = ts.findIndex((t, i) => plainWord(t) === 'OVER' && ts[i + 1]?.type === 'parens' && ts[i - 1]?.type === 'parens')
  if (k < 0) return null
  const fn = ts[k - 2]
  const func = fn && fn.type === 'name' ? fn.parts[fn.parts.length - 1].text.toUpperCase() : '분석 함수'
  const p = ts[k + 1] as Extract<Tok, { type: 'parens' }>
  const inner = stripComments(parensInner(doc, p))
  const partAt = topLevelWord(inner, /PARTITION\s+BY\b/i)
  const orderAt = topLevelWord(inner, /ORDER\s+BY\b/i)
  const frameAt = topLevelWord(inner, /(ROWS|RANGE|GROUPS)\b/i)
  const ends = [partAt, orderAt, frameAt].filter((x) => x >= 0)
  const until = (from: number) => {
    const after = ends.filter((x) => x > from)
    return after.length ? Math.min(...after) : inner.length
  }
  const section = (at: number, head: RegExp) => {
    const m = head.exec(inner.slice(at))
    return inner.slice(at + (m ? m[0].length : 0), until(at))
  }
  const partition = partAt >= 0 ? splitList(section(partAt, /^PARTITION\s+BY/i)) : []
  const order = orderAt >= 0 ? splitList(section(orderAt, /^ORDER\s+BY/i)).map(orderItemOf) : []
  const complete = p.closed && looksComplete(ts) && partition.every((x) => x !== '') && order.every((x) => x.expr !== '')
  return { func, partition: partition.filter((x) => x !== ''), order: order.filter((x) => x.expr !== ''), frame: frameAt >= 0, complete }
}

/**
 * USING·NATURAL로 합친 컬럼을 한정자 없이 쓴 곳을 COALESCE(…)로 바꾼다.
 * 문자열 속, 한정자 뒤(x.컬럼), 함수 이름(컬럼 뒤에 괄호)은 그대로 둔다.
 */
function substituteMerged(text: string, merged: JoinShape['using']): string {
  return text.replace(/'(?:[^']|'')*'?|"(?:[^"]|"")*"?|[\p{L}_][\p{L}\p{N}_$#]*/gu, (m, offset: number) => {
    if (m.startsWith("'")) return m
    const before = text.slice(0, offset).trimEnd()
    const after = text.slice(offset + m.length).trimStart()
    if (before.endsWith('.') || after.startsWith('.') || after.startsWith('(')) return m
    const hit = m.startsWith('"')
      ? merged.find((x) => x.name === m.slice(1, -1).replace(/""/g, '"'))
      : merged.find((x) => x.name.toUpperCase() === m.toUpperCase())
    return hit ? hit.expr : m
  })
}

/** WHERE 속 서브쿼리를 찾는다. 바깥 테이블을 한정자로 부르면 따로 실행할 수 없는 상관 서브쿼리다. */
function readSubqueries(doc: string, ct: Tok[], scope: Scoped[], tables: TableInfo[]): SubqueryUse[] {
  const out: SubqueryUse[] = []
  ct.forEach((t, k) => {
    const sql = subqueryText(doc, t)
    if (!sql || t.type !== 'parens' || !t.closed) return
    const prev = ct[k - 1]
    const w = prev ? (word(prev) ?? plainWord(prev)) : null
    const not = plainWord(ct[k - 2]) === 'NOT' || word(ct[k - 2]) === 'NOT'
    const role: SubqueryUse['role'] =
      w === 'EXISTS' ? (not ? 'NOT EXISTS' : 'EXISTS')
        : w === 'IN' ? (not ? 'NOT IN' : 'IN')
          : w === 'ANY' || w === 'SOME' ? 'ANY'
            : w === 'ALL' ? 'ALL'
              : prev?.type === 'op' ? 'SCALAR'
                : 'OTHER'
    // 안쪽에서 정의한 이름은 바깥 이름을 가린다.
    const inner = readShape(sql, sql.length, tables)
    const innerNames: string[] = []
    if (inner.state === 'select') {
      const slots: { slot: Slot; call: string | null }[] = [
        { slot: inner.base, call: inner.baseCall },
        ...inner.prior.map((j) => ({ slot: j.table, call: j.call })),
        ...(inner.join ? [{ slot: inner.join.table, call: inner.join.call }] : []),
      ]
      for (const x of slots) {
        if (x.call) innerNames.push(x.call.replace(/^"|"$/g, ''))
        if (x.slot.kind === 'table') innerNames.push(x.slot.table.name)
      }
    }
    const code = sql.replace(/'(?:[^']|'')*'?/g, ' ')
    let correlated = false
    for (const m of code.matchAll(REF)) {
      if (!m[1] || !m[2]) continue
      const q = part(m[1])
      if (innerNames.some((n) => sameName(q, n))) continue
      if (scope.some((s) => sameName(q, callName(s)))) correlated = true
    }
    out.push({ sql, role, correlated })
  })
  return out
}

const AGGREGATE = /\b(?:COUNT|SUM|AVG|MIN|MAX|LISTAGG|STDDEV|VARIANCE|MEDIAN|COLLECT|STATS_MODE)\s*\(/i

/** 집계 함수를 쓴 SELECT 항목. OVER가 붙은 분석 함수는 아니다. */
function isAggregate(item: SelectItem): boolean {
  const code = item.code.replace(/'(?:[^']|'')*'?/g, "''")
  // OVER (…)이든 이름 붙인 창(OVER w)이든 분석 함수는 집계가 아니다
  return AGGREGATE.test(code) && !/\bOVER\b/i.test(code)
}

/** ORDER BY가 끝나는 단어 */
const ORDER_END = new Set(['FETCH', 'LIMIT', 'OFFSET', 'FOR'])

/** 식 끝에 와도 별칭이 아닌 단어 */
const NOT_ALIAS = new Set(['END', 'NULL', 'TRUE', 'FALSE'])

/** SELECT 목록의 항목 하나: 식의 토큰, 쓴 그대로의 식, 서브쿼리를 비운 식(집계·컬럼을 찾을 때), 결과 별칭 */
type SelectItem = { ts: Tok[]; expr: string; code: string; alias: string | null }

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
      const code = body.map((t) => (subqueryText(doc, t) ? '()' : doc.slice(t.from, t.to))).join(' ')
      return { ts: body, expr: sliceText(doc, body), code: stripComments(code), alias }
    })
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[\p{L}_][\p{L}\p{N}_$#]*)`
const REF = new RegExp(String.raw`(${IDENT})\s*\.\s*(${IDENT})|(${IDENT})`, 'gu')

function part(text: string): NamePart {
  return text.startsWith('"') ? { text: text.slice(1, -1).replace(/""/g, '"'), quoted: true } : { text, quoted: false }
}

/** 고른 컬럼을 테이블별로 모은다. 식 속 컬럼도 센다. 문자열·함수 이름·서브쿼리 속 이름은 컬럼이 아니다. */
function pick(items: SelectItem[], base: Slot, priorSlots: Slot[], join: Slot | null): Picked | null {
  if (items.length === 0) return null
  type Key = 'base' | 'join' | number
  const sides: { key: Key; slot: TableSlot }[] = []
  if (base.kind === 'table') sides.push({ key: 'base', slot: base })
  priorSlots.forEach((p, k) => {
    if (p.kind === 'table') sides.push({ key: k, slot: p })
  })
  if (join?.kind === 'table') sides.push({ key: 'join', slot: join })
  const out = new Map<Key, 'all' | Set<string>>()
  const keys: Key[] = ['base', ...priorSlots.map((_, k) => k), 'join']
  for (const k of keys) out.set(k, new Set())
  const add = (key: Key, col: string) => {
    const set = out.get(key)
    if (set && set !== 'all') set.add(col)
  }
  const name = (s: (typeof sides)[number]) => s.slot.alias ?? s.slot.table.name
  for (const it of items) {
    const only = it.ts
    if (only.length === 1 && only[0].type === 'op' && only[0].text === '*') {
      for (const k of keys) out.set(k, 'all')
      continue
    }
    if (only.length === 2 && only[0].type === 'name' && only[0].open && only[1].type === 'op' && only[1].text === '*') {
      const q = only[0].parts[only[0].parts.length - 1]
      const side = sides.find((s) => sameName(q, name(s)))
      if (side) out.set(side.key, 'all')
      continue
    }
    // 문자열은 지우고, 이름 뒤에 (가 오면 함수 이름이므로 건너뛴다.
    const code = it.code.replace(/'(?:[^']|'')*'?/g, (m) => ' '.repeat(m.length))
    for (const m of code.matchAll(REF)) {
      const after = code.slice((m.index ?? 0) + m[0].length).trimStart()
      if (after.startsWith('(')) continue
      if (m[1] && m[2]) {
        const q = part(m[1])
        const side = sides.find((s) => sameName(q, name(s)))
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
  const order = (key: Key): 'all' | string[] => {
    const v = out.get(key)!
    if (v === 'all') return 'all'
    const side = sides.find((s) => s.key === key)
    return side ? side.slot.table.columns.map((c) => c.name).filter((c) => v.has(c)) : []
  }
  return { base: order('base'), join: order('join'), ...(priorSlots.length > 0 ? { prior: priorSlots.map((_, k) => order(k)) } : {}) }
}

/** ORDER BY 항목을 읽는다. 위치 번호와 SELECT 별칭은 그 식으로 바꾼다. */
/** SELECT 항목이 * 또는 별칭.*인지 */
const isStarItem = (it: SelectItem) =>
  (it.ts.length === 1 && it.ts[0].type === 'op' && it.ts[0].text === '*') ||
  (it.ts.length === 2 && it.ts[0].type === 'name' && it.ts[0].open && it.ts[1].type === 'op' && it.ts[1].text === '*')

/** ORDER BY. deferred: *가 있어 SELECT 목록을 펼친 뒤에 정할 위치 번호(items의 자리, 번호) */
function readOrder(
  doc: string,
  ct: Tok[],
  select: SelectItem[],
  call: string | null,
  joinCall: string | null,
): { order: OrderShape; deferred: { at: number; n: number }[] } {
  const text = sliceText(doc, ct)
  const deferred: { at: number; n: number }[] = []
  const starred = select.some(isStarItem)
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
    if (only?.type === 'literal' && /^\d+$/.test(only.text) && starred) {
      deferred.push({ at: items.length, n: Number(only.text) })
    } else if (only?.type === 'literal' && /^\d+$/.test(only.text)) {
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
  return { order: { text, items, complete: complete && items.length > 0, blocked: blockedWord(text), issue, call, joinCall }, deferred }
}

/**
 * *가 있는 SELECT의 ORDER BY 위치 번호를 펼친 결과 컬럼으로 정한다.
 * *를 다 펼치지 못했으면(컬럼을 모르는 자리) 짐작하지 않고 unresolved로 둔다.
 */
function resolvePositions(order: OrderShape, deferred: { at: number; n: number }[], output: OutputShape | null): OrderShape {
  if (deferred.length === 0) return order
  if (!output?.expanded) {
    return { ...order, unresolved: true, items: order.items.map((it, i) => (deferred.some((d) => d.at === i) ? { ...it, expr: '' } : it)) }
  }
  let issue = order.issue
  const items = order.items.map((it, i) => {
    const d = deferred.find((x) => x.at === i)
    if (!d) return it
    const target = output.items[d.n - 1]
    if (!target) issue ??= `ORDER BY ${d.n}: SELECT에 ${d.n}번째 항목이 없습니다`
    return { ...it, expr: target?.expr ?? '' }
  })
  return { ...order, items, issue, complete: order.complete && !issue }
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

/** INSERT·UPDATE·DELETE를 읽는다. INSERT ALL처럼 단계 미리보기가 없는 모양이면 null. */
function readDml(doc: string, ts: Tok[], tables: TableInfo[], kind: DmlShape['kind']): DmlShape | null {
  let i = 1
  if (kind === 'INSERT') {
    if (word(ts[1]) !== 'INTO') return null
    i = 2
  } else if (kind === 'DELETE' && word(ts[1]) === 'FROM') {
    i = 2
  }
  const tableRead = readTable(doc, ts, i, tables)
  i = tableRead.next
  const shape: DmlShape = {
    state: 'dml',
    sql: sliceText(doc, ts),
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
