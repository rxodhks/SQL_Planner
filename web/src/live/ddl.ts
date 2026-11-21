import type { TableInfo } from '../api'
import type { Slot } from './queryShape'

/**
 * 구조를 바꾸는 문장(DDL)과 트랜잭션 문장. 실행하지 않고, 무엇이 어떻게 바뀔지를 미리 보여 줄 만큼만 읽는다.
 *
 * - CREATE_TABLE: name에 새 테이블, columns(정의) 또는 asSelect(AS SELECT …)
 * - CREATE_VIEW: name에 뷰, asSelect
 * - DROP·TRUNCATE: table
 * - ADD_COLUMN: table, columns, defaultValue, notNull
 * - DROP_COLUMN: table, target(지울 컬럼)
 * - MODIFY: table, target(바꾸는 컬럼). NOT NULL로 바꾸면 constraint
 * - CONSTRAINT: table, constraint
 * - RENAME: table, name(새 이름) / RENAME_COLUMN: table, target [옛 이름, 새 이름]
 * - INDEX: name, table, target(컬럼), unique
 * - SEQUENCE: name, sequence
 * - TX: name(COMMIT·ROLLBACK·SAVEPOINT), target(세이브포인트)
 */
export type DdlKind =
  | 'CREATE_TABLE'
  | 'CREATE_VIEW'
  | 'DROP'
  | 'TRUNCATE'
  | 'ADD_COLUMN'
  | 'DROP_COLUMN'
  | 'MODIFY'
  | 'CONSTRAINT'
  | 'RENAME'
  | 'RENAME_COLUMN'
  | 'INDEX'
  | 'SEQUENCE'
  | 'TX'

export type ConstraintKind = 'PRIMARY' | 'UNIQUE' | 'CHECK' | 'NOT_NULL' | 'FOREIGN'

export type DdlConstraint = { kind: ConstraintKind; columns: string[]; check: string | null; refTable: string | null; refColumns: string[] }

export type DdlShape = {
  state: 'ddl'
  kind: DdlKind
  name: string
  table: Slot | null
  columns: { name: string; type: string }[]
  asSelect: string | null
  defaultValue: string | null
  notNull: boolean
  constraint: DdlConstraint | null
  target: string[]
  unique: boolean
  sequence: { start: number; step: number } | null
  /** 다 쓴 것 같으면 true. true일 때만 DB에 묻는다. */
  complete: boolean
  /** 데이터를 바꿀 수 있는 단어가 식 안에 있으면 그 단어 */
  blocked: string | null
  /** 다 썼지만 DB가 받아들이지 않을 것(이름이 없거나 겹침) */
  issue: string | null
}

export const NAME = String.raw`("[^"]+"|[A-Za-z_][\w$#]*(?:\.(?:"[^"]+"|[A-Za-z_][\w$#]*))?)`

/** 쓴 이름을 DB가 저장하는 이름으로: 따옴표 없으면 대문자, 스키마 이름은 뗀다. */
export function norm(raw: string): string {
  const last = raw.split('.').pop() ?? raw
  return last.startsWith('"') ? last.slice(1, -1) : last.toUpperCase()
}

/** 맨 바깥 쉼표로 나눈다(괄호·따옴표 안의 쉼표는 그대로). */
export function splitTop(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote: string | null = null
  let cur = ''
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
    } else if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

/** text의 from 위치부터 첫 괄호의 짝이 맞는 안쪽과 끝 위치. 닫히지 않았으면 null. */
export function parens(text: string, from: number): { inner: string; end: number } | null {
  const open = text.indexOf('(', from)
  if (open < 0) return null
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return { inner: text.slice(open + 1, i), end: i + 1 }
    }
  }
  return null
}

export const balanced = (text: string) => {
  let depth = 0
  let quote: string | null = null
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = null
    } else if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    if (depth < 0) return false
  }
  return depth === 0 && quote === null
}

const names = (list: string) => splitTop(list).map(norm)

const CONSTRAINT_LINE = /^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)\b/i

/** "이름 타입 [DEFAULT 식] [NOT NULL] …" 컬럼 정의 */
function columnDef(text: string): { name: string; type: string; defaultValue: string | null; notNull: boolean } | null {
  const m = new RegExp(String.raw`^${NAME}\s+([A-Za-z_][\w ]*?(?:\s*\([^)]*\))?)(?=\s|$)([\s\S]*)$`, 'i').exec(text.trim())
  if (!m) return null
  const rest = m[3]
  const def = /\bDEFAULT\s+([\s\S]+?)(?=\s+(?:NOT\s+NULL|NULL|CONSTRAINT|PRIMARY|UNIQUE|CHECK|REFERENCES)\b|\s*$)/i.exec(rest)
  return { name: norm(m[1]), type: m[2].trim().replace(/\s+/g, ' ').toUpperCase(), defaultValue: def ? def[1].trim() : null, notNull: /\bNOT\s+NULL\b/i.test(rest) }
}

/** CONSTRAINT 이름 뒤의 제약 하나: PRIMARY KEY (…) | UNIQUE (…) | CHECK (…) | FOREIGN KEY (…) REFERENCES t (…) */
function constraintOf(text: string): { constraint: DdlConstraint; complete: boolean } | null {
  const body = text.replace(/^CONSTRAINT\s+\S+\s+/i, '')
  const head = /^(PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.exec(body)
  if (!head) return null
  const word = head[1].toUpperCase().split(/\s+/)[0]
  const kind: ConstraintKind = word === 'PRIMARY' ? 'PRIMARY' : word === 'FOREIGN' ? 'FOREIGN' : (word as ConstraintKind)
  const p = parens(body, head[0].length)
  const constraint: DdlConstraint = { kind, columns: [], check: null, refTable: null, refColumns: [] }
  if (!p) return { constraint, complete: false }
  if (kind === 'CHECK') constraint.check = p.inner.trim()
  else constraint.columns = names(p.inner)
  let complete = /^\s*$/.test(body.slice(p.end)) || kind === 'FOREIGN'
  if (kind === 'FOREIGN') {
    const ref = new RegExp(String.raw`^\s*REFERENCES\s+${NAME}`, 'i').exec(body.slice(p.end))
    const rp = ref ? parens(body, p.end + ref[0].length) : null
    complete = !!ref && !!rp
    if (ref) constraint.refTable = norm(ref[1])
    if (rp) constraint.refColumns = names(rp.inner)
  }
  return { constraint, complete: complete && constraint.columns.length + (constraint.check ? 1 : 0) > 0 }
}

/**
 * DDL·트랜잭션 문장을 읽는다. 해당하지 않으면 null.
 * text는 주석을 뺀 문장 하나, blocked는 데이터를 바꿀 수 있는 단어를 찾는 함수(조회 미리보기와 같은 기준).
 */
export function readDdl(text: string, tables: TableInfo[], blocked: (s: string) => string | null): DdlShape | null {
  const sql = text.trim().replace(/;\s*$/, '').trim()
  const first = /^\w+/.exec(sql)?.[0].toUpperCase()
  if (!first || !['CREATE', 'DROP', 'TRUNCATE', 'ALTER', 'RENAME', 'COMMIT', 'ROLLBACK', 'SAVEPOINT'].includes(first)) return null

  const findTable = (raw: string) => {
    const quoted = (raw.split('.').pop() ?? '').startsWith('"')
    const n = norm(raw)
    return tables.find((t) => (quoted ? t.name === n : t.name.toUpperCase() === n)) ?? null
  }
  const slotOf = (raw: string): Slot => {
    const t = findTable(raw)
    return t ? { kind: 'table', table: t, alias: null } : { kind: 'unknown', text: raw }
  }
  const shape = (kind: DdlKind, over: Partial<DdlShape>): DdlShape => ({
    state: 'ddl',
    kind,
    name: '',
    table: null,
    columns: [],
    asSelect: null,
    defaultValue: null,
    notNull: false,
    constraint: null,
    target: [],
    unique: false,
    sequence: null,
    complete: true,
    blocked: null,
    issue: null,
    ...over,
  })
  /** 테이블에 없는 컬럼이면 그 이유 */
  const missing = (slot: Slot | null, cols: string[]): string | null => {
    if (!slot || slot.kind !== 'table') return null
    const bad = cols.find((c) => !slot.table.columns.some((x) => x.name.toUpperCase() === c.toUpperCase()))
    return bad ? `${slot.table.name}에 ${bad} 컬럼이 없습니다` : null
  }
  const tableIssue = (slot: Slot | null) => (slot?.kind === 'unknown' ? `${slot.text}라는 테이블이 없어 DB가 오류를 냅니다` : null)
  const ok = balanced(sql)

  // 트랜잭션
  if (first === 'COMMIT' || first === 'ROLLBACK' || first === 'SAVEPOINT') {
    const sp = /(?:SAVEPOINT|TO)\s+(?:SAVEPOINT\s+)?("[^"]+"|[A-Za-z_][\w$#]*)\s*$/i.exec(sql)
    const target = sp && !/^(SAVEPOINT|TO|WORK)$/i.test(sp[1]) ? [norm(sp[1])] : []
    return shape('TX', { name: first, target, complete: first !== 'SAVEPOINT' || target.length > 0 })
  }

  let m: RegExpExecArray | null
  // CREATE TABLE … AS SELECT / CREATE VIEW … AS SELECT
  if ((m = new RegExp(String.raw`^CREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?TABLE\s+${NAME}(?:\s*\([^)]*\))?\s+AS\s+((?:SELECT|WITH)\b[\s\S]*)$`, 'i').exec(sql))) {
    const name = norm(m[1])
    return shape('CREATE_TABLE', { name, asSelect: m[2].trim(), complete: ok, blocked: blocked(m[2]), issue: findTable(m[1]) ? `${name}라는 테이블이 이미 있어 DB가 오류를 냅니다` : null })
  }
  if ((m = new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:NO\s*)?FORCE\s+)?VIEW\s+${NAME}(?:\s*\([^)]*\))?\s+AS\s+((?:SELECT|WITH)\b[\s\S]*)$`, 'i').exec(sql))) {
    return shape('CREATE_VIEW', { name: norm(m[1]), asSelect: m[2].trim(), complete: ok, blocked: blocked(m[2]) })
  }
  if ((m = new RegExp(String.raw`^CREATE\s+(?:GLOBAL\s+TEMPORARY\s+)?TABLE\s+${NAME}\s*`, 'i').exec(sql))) {
    const name = norm(m[1])
    const p = parens(sql, m[0].length)
    const columns = p
      ? splitTop(p.inner)
          .filter((line) => !CONSTRAINT_LINE.test(line))
          .map(columnDef)
          .filter((c): c is NonNullable<typeof c> => c !== null)
          .map(({ name: n, type }) => ({ name: n, type }))
      : []
    return shape('CREATE_TABLE', { name, columns, complete: !!p && columns.length > 0, issue: findTable(m[1]) ? `${name}라는 테이블이 이미 있어 DB가 오류를 냅니다` : null })
  }
  if ((m = new RegExp(String.raw`^CREATE\s+(UNIQUE\s+|BITMAP\s+)?INDEX\s+${NAME}\s+ON\s+${NAME}\s*`, 'i').exec(sql))) {
    const table = slotOf(m[3])
    const p = parens(sql, m[0].length)
    const target = p ? names(p.inner).map((c) => c.replace(/\s+(ASC|DESC)$/i, '')) : []
    return shape('INDEX', { name: norm(m[2]), table, target, unique: /UNIQUE/i.test(m[1] ?? ''), complete: !!p && target.length > 0, issue: tableIssue(table) ?? missing(table, target) })
  }
  if ((m = new RegExp(String.raw`^CREATE\s+SEQUENCE\s+${NAME}([\s\S]*)$`, 'i').exec(sql))) {
    const start = /\bSTART\s+WITH\s+(-?\d+)/i.exec(m[2])
    const step = /\bINCREMENT\s+BY\s+(-?\d+)/i.exec(m[2])
    return shape('SEQUENCE', { name: norm(m[1]), sequence: { start: start ? Number(start[1]) : 1, step: step ? Number(step[1]) : 1 }, complete: !/\b(START\s+WITH|INCREMENT\s+BY)\s*$/i.test(m[2]) })
  }
  if ((m = new RegExp(String.raw`^DROP\s+(VIEW|INDEX|SEQUENCE|SYNONYM|MATERIALIZED\s+VIEW)\s+${NAME}`, 'i').exec(sql))) {
    return shape('DROP', { name: norm(m[2]), target: [m[1].toUpperCase().replace(/\s+/g, ' ')] })
  }
  if ((m = new RegExp(String.raw`^DROP\s+TABLE\s+${NAME}`, 'i').exec(sql))) {
    const table = slotOf(m[1])
    return shape('DROP', { name: norm(m[1]), table, issue: tableIssue(table) })
  }
  if ((m = new RegExp(String.raw`^TRUNCATE\s+TABLE\s+${NAME}`, 'i').exec(sql))) {
    const table = slotOf(m[1])
    return shape('TRUNCATE', { name: norm(m[1]), table, issue: tableIssue(table) })
  }
  if ((m = new RegExp(String.raw`^RENAME\s+${NAME}\s+TO\s+${NAME}\s*$`, 'i').exec(sql))) {
    const table = slotOf(m[1])
    return shape('RENAME', { name: norm(m[2]), table, issue: tableIssue(table) })
  }
  if ((m = new RegExp(String.raw`^ALTER\s+TABLE\s+${NAME}\s+([\s\S]*)$`, 'i').exec(sql))) {
    const table = slotOf(m[1])
    const rest = m[2].trim()
    const base = { name: norm(m[1]), table }
    let r: RegExpExecArray | null
    if ((r = new RegExp(String.raw`^RENAME\s+TO\s+${NAME}\s*$`, 'i').exec(rest))) {
      return shape('RENAME', { ...base, name: norm(r[1]), issue: tableIssue(table) })
    }
    if ((r = new RegExp(String.raw`^RENAME\s+COLUMN\s+${NAME}\s+TO\s+${NAME}\s*$`, 'i').exec(rest))) {
      const target = [norm(r[1]), norm(r[2])]
      return shape('RENAME_COLUMN', { ...base, target, issue: tableIssue(table) ?? missing(table, [target[0]]) })
    }
    if (/^ADD\b/i.test(rest)) {
      const body = rest.replace(/^ADD\s*/i, '')
      const c = constraintOf(body)
      if (c) {
        const issue = tableIssue(table) ?? missing(table, c.constraint.columns)
        return shape('CONSTRAINT', { ...base, constraint: c.constraint, complete: c.complete && ok, blocked: c.constraint.check ? blocked(c.constraint.check) : null, issue })
      }
      const p = body.startsWith('(') ? parens(body, 0) : null
      const defs = (p ? splitTop(p.inner) : [body]).map(columnDef)
      if (defs.length === 1 && defs[0]) {
        const d = defs[0]
        const exists = table.kind === 'table' && table.table.columns.some((x) => x.name.toUpperCase() === d.name)
        return shape('ADD_COLUMN', {
          ...base,
          columns: [{ name: d.name, type: d.type }],
          defaultValue: d.defaultValue,
          notNull: d.notNull,
          complete: ok && (!body.startsWith('(') || !!p),
          blocked: d.defaultValue ? blocked(d.defaultValue) : null,
          issue: tableIssue(table) ?? (exists ? `${d.name} 컬럼이 이미 있어 DB가 오류를 냅니다` : null),
        })
      }
      return shape('ADD_COLUMN', { ...base, complete: false })
    }
    if (/^DROP\b/i.test(rest)) {
      const one = new RegExp(String.raw`^DROP\s+COLUMN\s+${NAME}\s*$`, 'i').exec(rest)
      const many = !one ? parens(rest, 0) : null
      const target = one ? [norm(one[1])] : many ? names(many.inner) : []
      return shape('DROP_COLUMN', { ...base, target, complete: target.length > 0, issue: tableIssue(table) ?? missing(table, target) })
    }
    if (/^MODIFY\b/i.test(rest)) {
      const body = rest.replace(/^MODIFY\s*/i, '')
      const p = body.startsWith('(') ? parens(body, 0) : null
      const inner = p ? p.inner : body
      const col = new RegExp(String.raw`^\s*${NAME}`, 'i').exec(inner)
      const target = col ? [norm(col[1])] : []
      const notNull = /\bNOT\s+NULL\b/i.test(inner)
      const issue = tableIssue(table) ?? missing(table, target)
      if (notNull) {
        return shape('CONSTRAINT', { ...base, target, constraint: { kind: 'NOT_NULL', columns: target, check: null, refTable: null, refColumns: [] }, complete: ok && target.length > 0, issue })
      }
      return shape('MODIFY', { ...base, target, complete: ok && target.length > 0 && inner.trim().split(/\s+/).length > 1, issue })
    }
    return shape('MODIFY', { ...base, complete: false })
  }
  // 쓰는 중: 첫 단어만 보고 종류를 정한다.
  if (/^CREATE\s+(OR\s+REPLACE\s+)?(\w+\s+)*VIEW\b/i.test(sql)) return shape('CREATE_VIEW', { complete: false })
  if (/^CREATE\s+(UNIQUE\s+|BITMAP\s+)?INDEX\b/i.test(sql)) return shape('INDEX', { complete: false })
  if (/^CREATE\s+SEQUENCE\b/i.test(sql)) return shape('SEQUENCE', { complete: false })
  if (/^CREATE\s+(GLOBAL\s+TEMPORARY\s+)?TABLE\b/i.test(sql)) return shape('CREATE_TABLE', { complete: false })
  if (/^DROP\b/i.test(sql)) return shape('DROP', { complete: false })
  if (/^TRUNCATE\b/i.test(sql)) return shape('TRUNCATE', { complete: false })
  if (/^RENAME\b/i.test(sql)) return shape('RENAME', { complete: false })
  if (/^ALTER\b/i.test(sql)) return shape('MODIFY', { complete: false })
  return null
}
