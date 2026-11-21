import type { QueryResult } from './api'

/**
 * 입력창 내용을 실행할 문장으로 나눈다(SQL Developer·SQL*Plus와 같은 규칙).
 * - SQL 문장은 ;에서 끝난다(;는 빼고 보낸다).
 * - PL/SQL 블록(DECLARE·BEGIN, CREATE PROCEDURE·FUNCTION·PACKAGE·TRIGGER·TYPE)은 안에 ;가 있으므로
 *   /만 있는 줄이나 입력 끝에서 끝난다(END;는 그대로 보낸다).
 * - /만 있는 줄은 어떤 문장이든 끝낸다.
 * - SQL*Plus 명령(SET SERVEROUTPUT, EXEC, SHOW ERRORS 등)은 한 줄로 끝난다.
 * 문자열('…', q'[…]'), 따옴표 이름("…"), 주석 속의 ;와 /는 보지 않는다.
 */
export type PieceKind = 'sql' | 'plsql' | 'sqlplus'

export type Piece = {
  text: string
  kind: PieceKind
  /** text의 시작·끝 위치 */
  from: number
  to: number
  /** 끝내는 기호(; 또는 / 줄)까지 포함한 끝. 커서로 문장을 고를 때 쓴다. */
  end: number
  /** text가 시작하는 줄(1부터) */
  line: number
}

const SQLPLUS = new Set([
  'SET', 'SHOW', 'SHO', 'EXEC', 'EXECUTE', 'PROMPT', 'SPOOL', 'DESC', 'DESCRIBE', 'CLEAR', 'COLUMN', 'COL',
  'VAR', 'VARIABLE', 'PRINT', 'REM', 'REMARK', 'CONN', 'CONNECT', 'DISCONNECT', 'TTITLE', 'BTITLE', 'BREAK',
  'COMPUTE', 'PAUSE', 'ACCEPT', 'DEFINE', 'UNDEFINE', 'WHENEVER', 'START', 'HOST', 'EXIT', 'QUIT', 'TIMING',
])
/** SET으로 시작해도 SQL인 문장 */
const SQL_SET = new Set(['TRANSACTION', 'ROLE', 'CONSTRAINT', 'CONSTRAINTS'])

const PLSQL_HEAD =
  /^(?:DECLARE|BEGIN)\b|^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE)\b/i

const CLOSE: Record<string, string> = { '[': ']', '(': ')', '{': '}', '<': '>' }
const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_$#]/u.test(c)

/** 문자열·이름·주석이면 그 끝 위치, 아니면 null */
function skipQuoted(doc: string, i: number): number | null {
  const c = doc[i]
  // q'[…]' 같은 대체 따옴표(앞에 N이 붙을 수 있다)
  const q = /^[nN]?[qQ]'/.exec(doc.slice(i, i + 3))
  if (q && !isWordChar(doc[i - 1])) {
    const open = doc[i + q[0].length]
    if (open !== undefined) {
      const close = CLOSE[open] ?? open
      const end = doc.indexOf(`${close}'`, i + q[0].length + 1)
      return end < 0 ? doc.length : end + 2
    }
  }
  if (c === "'" || c === '"') {
    let j = i + 1
    while (j < doc.length) {
      if (doc[j] === c) {
        if (doc[j + 1] === c) {
          j += 2
          continue
        }
        return j + 1
      }
      j++
    }
    return doc.length
  }
  if (c === '-' && doc[i + 1] === '-') {
    const nl = doc.indexOf('\n', i)
    return nl < 0 ? doc.length : nl
  }
  if (c === '/' && doc[i + 1] === '*') {
    const end = doc.indexOf('*/', i + 2)
    return end < 0 ? doc.length : end + 2
  }
  return null
}

/** i가 줄 처음이고 그 줄이 /뿐이면 그 줄 끝(다음 줄 시작) 위치 */
function slashLine(doc: string, i: number): number | null {
  if (i > 0 && doc[i - 1] !== '\n') return null
  const nl = doc.indexOf('\n', i)
  const lineEnd = nl < 0 ? doc.length : nl
  return doc.slice(i, lineEnd).trim() === '/' ? (nl < 0 ? doc.length : nl + 1) : null
}

/** 주석과 공백을 건너뛴 위치 */
function skipBlank(doc: string, i: number): number {
  while (i < doc.length) {
    if (/\s/.test(doc[i])) i++
    else if ((doc[i] === '-' && doc[i + 1] === '-') || (doc[i] === '/' && doc[i + 1] === '*')) i = skipQuoted(doc, i)!
    else break
  }
  return i
}

function kindAt(doc: string, i: number): PieceKind {
  const head = doc.slice(skipBlank(doc, i), skipBlank(doc, i) + 200)
  if (head.startsWith('@')) return 'sqlplus'
  const words = head.match(/[\p{L}_][\p{L}\p{N}_$#]*/gu) ?? []
  const first = /^[\p{L}_]/u.test(head) ? words[0]?.toUpperCase() : undefined
  if (first && SQLPLUS.has(first) && !(first === 'SET' && SQL_SET.has(words[1]?.toUpperCase() ?? ''))) return 'sqlplus'
  return PLSQL_HEAD.test(head) ? 'plsql' : 'sql'
}

export function splitScript(doc: string): Piece[] {
  const pieces: Piece[] = []
  let i = 0
  while (i < doc.length) {
    // 문장 사이의 공백, 빈 ;, 남은 / 줄은 건너뛴다.
    while (i < doc.length) {
      const slash = slashLine(doc, i)
      if (slash !== null) i = slash
      else if (/\s/.test(doc[i]) || doc[i] === ';') i++
      else break
    }
    if (i >= doc.length) break
    const start = i
    const kind = kindAt(doc, start)
    let stop = doc.length
    let end = doc.length
    if (kind === 'sqlplus') {
      const codeStart = skipBlank(doc, start)
      const nl = doc.indexOf('\n', codeStart)
      stop = nl < 0 ? doc.length : nl
      end = stop
    } else {
      let j = start
      while (j < doc.length) {
        const slash = slashLine(doc, j)
        if (slash !== null) {
          stop = j
          end = slash
          break
        }
        const skipped = skipQuoted(doc, j)
        if (skipped !== null) {
          j = Math.max(skipped, j + 1)
          continue
        }
        if (kind === 'sql' && doc[j] === ';') {
          stop = j
          end = j + 1
          break
        }
        j++
      }
    }
    let raw = doc.slice(start, stop)
    if (kind === 'sqlplus') raw = raw.replace(/;\s*$/, '')
    const lead = raw.length - raw.trimStart().length
    const text = raw.trim()
    i = Math.max(end, start + 1)
    // 주석뿐인 조각은 문장이 아니다.
    if (skipBlank(text, 0) >= text.length) continue
    const from = start + lead
    pieces.push({ text, kind, from, to: from + text.length, end, line: doc.slice(0, from).split('\n').length })
  }
  return pieces
}

/** 커서가 있는 문장. 문장 사이나 끝에 있으면 바로 앞 문장, 맨 앞이면 첫 문장. */
export function pieceAt(doc: string, pos: number): Piece | null {
  const pieces = splitScript(doc)
  if (pieces.length === 0) return null
  const inside = pieces.find((p) => p.from <= pos && pos <= p.end)
  if (inside) return inside
  const before = pieces.filter((p) => p.end <= pos)
  return before.length > 0 ? before[before.length - 1] : pieces[0]
}

export type Runnable = { sql: string } | { note: string }

/** 서버에 보낼 SQL. SQL*Plus 명령은 바꾸거나(EXEC) 안내만 한다. */
export function toRunnable(p: Piece): Runnable {
  if (p.kind !== 'sqlplus') return { sql: p.text }
  const words = p.text.trim().split(/\s+/)
  const first = words[0].toUpperCase()
  if (first === 'EXEC' || first === 'EXECUTE') {
    const call = p.text.trim().slice(words[0].length).trim().replace(/;\s*$/, '')
    return { sql: `BEGIN ${call}; END;` }
  }
  if (first === 'SET' && /^SERVEROUT/i.test(words[1] ?? '')) return { note: 'DBMS_OUTPUT 출력은 항상 보여 주므로 따로 켤 필요가 없습니다' }
  if ((first === 'SHOW' || first === 'SHO') && /^ERR/i.test(words[1] ?? '')) return { note: '컴파일 오류는 프로그램을 만들 때 자동으로 보여 줍니다' }
  if (first === 'PROMPT') return { note: p.text.trim().slice(words[0].length).trim() }
  return { note: `${first.startsWith('@') ? '@' : first}: SQL*Plus 명령이라 실행하지 않습니다` }
}

const PROGRAM =
  /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NON)?EDITIONABLE\s+)?(PACKAGE|PROCEDURE|FUNCTION|TRIGGER|TYPE)\b/i

/**
 * 오라클 컴파일 오류의 1번 줄이 입력창의 몇 번째 줄인지. 프로그램을 만드는 문장이 아니면 null.
 * 오라클은 CREATE OR REPLACE를 뺀 PROCEDURE 등부터 1번 줄로 세고, 트리거는 본문(DECLARE·BEGIN)부터 센다.
 */
export function sourceLine(p: Piece): number | null {
  const m = PROGRAM.exec(p.text)
  if (!m) return null
  let at = m.index + m[0].length - m[1].length
  if (m[1].toUpperCase() === 'TRIGGER') {
    const body = /\b(?:DECLARE|BEGIN|COMPOUND\s+TRIGGER)\b/i.exec(p.text.slice(at))
    if (body) at += body.index
  }
  return p.line + (p.text.slice(0, at).match(/\n/g)?.length ?? 0)
}

/** 컴파일 오류(ERROR)가 있으면 그 프로그램은 쓸 수 없다. 경고(WARNING)만 있으면 쓸 수 있다. */
export const failedToCompile = (r: QueryResult) => (r.compileErrors ?? []).some((e) => e.attribute !== 'WARNING')

/** 문자열·주석·괄호 속을 지운 맨 바깥 글. 맨 바깥의 단어만 보려고 쓴다. */
function topLevel(sql: string): string {
  let out = ''
  let depth = 0
  for (let i = 0; i < sql.length; ) {
    const skipped = skipQuoted(sql, i)
    if (skipped !== null) {
      out += ' '
      i = Math.max(skipped, i + 1)
      continue
    }
    const c = sql[i]
    if (c === '(') depth++
    if (depth === 0) out += c
    if (c === ')') {
      depth = Math.max(0, depth - 1)
      out += ' '
    }
    i++
  }
  return out
}

/**
 * 실행 전에 한 번 더 물어볼 문장이면 그 이유. 되돌릴 수 없는 DROP·TRUNCATE와
 * WHERE 없이 모든 행을 바꾸는 DELETE·UPDATE.
 */
export function dangerOf(sql: string): string | null {
  const words = topLevel(sql).match(/[\p{L}_"][\p{L}\p{N}_$#".]*/gu) ?? []
  const up = words.map((w) => w.toUpperCase())
  const first = up[0]
  if (first === 'DROP' && words[1]) {
    const name = up[2] === 'IF' && up[3] === 'EXISTS' ? words[4] : words[2]
    return `DROP ${up[1]} ${name ?? ''}`.trim() + ': 지운 것은 롤백으로 되돌릴 수 없습니다'
  }
  if (first === 'TRUNCATE' && words[1]) {
    return `TRUNCATE ${up[1]} ${words[2] ?? ''}`.trim() + ': 모든 행이 지워지며 롤백으로 되돌릴 수 없습니다'
  }
  if (first === 'DELETE' && !up.includes('WHERE')) {
    const table = up[1] === 'FROM' ? words[2] : words[1]
    return `DELETE FROM ${table ?? ''}`.trim() + ': WHERE가 없어 모든 행이 지워집니다'
  }
  if (first === 'UPDATE' && !up.includes('WHERE')) {
    return `UPDATE ${words[1] ?? ''}`.trim() + ': WHERE가 없어 모든 행이 바뀝니다'
  }
  return null
}
