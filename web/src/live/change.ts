import type { TableInfo } from '../api'
import { NAME, balanced, norm, parens, splitTop } from './ddl'
import type { Slot } from './queryShape'

/**
 * MERGE INTO 대상 [별칭] USING 원본 [별칭] ON (조건)
 *   WHEN MATCHED THEN UPDATE SET … [WHERE …] [DELETE WHERE …]
 *   WHEN NOT MATCHED THEN INSERT [(컬럼…)] VALUES (…) [WHERE …]
 * source는 원본 테이블 이름, sourceSubquery는 USING (SELECT …)의 SELECT.
 */
export type MergeShape = {
  state: 'merge'
  /** 쓴 문장 그대로(DB가 실행하지 않고 해석만 해 본다) */
  sql?: string
  target: Slot
  targetAlias: string | null
  source: string | null
  sourceSubquery: string | null
  sourceAlias: string | null
  on: string | null
  sets: { column: string; expr: string }[]
  updateWhere: string | null
  deleteWhere: string | null
  insertColumns: string[]
  insertValues: string[]
  insertWhere: string | null
  complete: boolean
  blocked: string | null
}

/** INSERT ALL·FIRST의 INTO 하나. when은 그 INTO가 속한 WHEN 조건, else는 ELSE 뒤의 INTO. */
export type InsertBranchShape = { when: string | null; else: boolean; table: Slot; columns: string[]; values: string[] }

export type InsertMultiShape = {
  state: 'insertMulti'
  /** 쓴 문장 그대로(DB가 실행하지 않고 해석만 해 본다) */
  sql?: string
  mode: 'ALL' | 'FIRST'
  select: string
  branches: InsertBranchShape[]
  complete: boolean
  blocked: string | null
}

const WORD_AT = (text: string, i: number, word: string) =>
  text.slice(i, i + word.length).toUpperCase() === word && !/[\w$#]/.test(text[i + word.length] ?? '') && !/[\w$#]/.test(text[i - 1] ?? '')

/** 괄호·따옴표 밖에서 word(대문자)가 처음 나오는 자리. 없으면 -1. */
function topIndex(text: string, word: string, from = 0): number {
  let depth = 0
  let quote: string | null = null
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0 && WORD_AT(text, i, word)) return i
  }
  return -1
}

/** 괄호·따옴표 밖에서 마지막으로 word가 나오는 자리 */
function lastTopIndex(text: string, word: string): number {
  let at = -1
  for (let i = topIndex(text, word); i >= 0; i = topIndex(text, word, i + 1)) at = i
  return at
}

function slotOf(raw: string, tables: TableInfo[]): Slot {
  const quoted = (raw.split('.').pop() ?? '').startsWith('"')
  const n = norm(raw)
  const t = tables.find((x) => (quoted ? x.name === n : x.name.toUpperCase() === n))
  return t ? { kind: 'table', table: t, alias: null } : { kind: 'unknown', text: raw }
}

const NOT_ALIAS = /^(ON|USING|WHEN|SET|WHERE)$/i

export function readMerge(text: string, tables: TableInfo[], blocked: (s: string) => string | null): MergeShape | null {
  const sql = text.trim().replace(/;\s*$/, '').trim()
  if (!/^MERGE\b/i.test(sql)) return null
  const shape: MergeShape = {
    state: 'merge',
    sql,
    target: { kind: 'waiting' },
    targetAlias: null,
    source: null,
    sourceSubquery: null,
    sourceAlias: null,
    on: null,
    sets: [],
    updateWhere: null,
    deleteWhere: null,
    insertColumns: [],
    insertValues: [],
    insertWhere: null,
    complete: false,
    blocked: null,
  }
  const head = new RegExp(String.raw`^MERGE\s+INTO\s+${NAME}(?:\s+(?:AS\s+)?([A-Za-z_][\w$#]*))?\s+USING\s+`, 'i').exec(sql)
  if (!head) return shape
  shape.target = slotOf(head[1], tables)
  if (head[2] && !NOT_ALIAS.test(head[2])) shape.targetAlias = head[2]
  let i = head[0].length
  if (sql[i] === '(') {
    const p = parens(sql, i)
    if (!p) return shape
    shape.sourceSubquery = p.inner.trim()
    i = p.end
  } else {
    const m = new RegExp(String.raw`^${NAME}`, 'i').exec(sql.slice(i))
    if (!m) return shape
    shape.source = m[1]
    i += m[0].length
  }
  const alias = /^\s+(?:AS\s+)?([A-Za-z_][\w$#]*)/i.exec(sql.slice(i))
  if (alias && !NOT_ALIAS.test(alias[1])) {
    shape.sourceAlias = alias[1]
    i += alias[0].length
  }
  const onAt = /^\s*ON\s*/i.exec(sql.slice(i))
  if (!onAt) return shape
  const on = parens(sql, i + onAt[0].length)
  if (!on) return shape
  shape.on = on.inner.trim()
  const rest = sql.slice(on.end)

  // WHEN MATCHED / WHEN NOT MATCHED 두 부분으로 나눈다.
  const parts: { matched: boolean; body: string }[] = []
  const marks: { at: number; matched: boolean; len: number }[] = []
  for (let k = topIndex(rest, 'WHEN'); k >= 0; k = topIndex(rest, 'WHEN', k + 1)) {
    const m = /^WHEN\s+(NOT\s+)?MATCHED\s+THEN\s*/i.exec(rest.slice(k))
    if (m) marks.push({ at: k, matched: !m[1], len: m[0].length })
  }
  marks.forEach((m, n) => parts.push({ matched: m.matched, body: rest.slice(m.at + m.len, n + 1 < marks.length ? marks[n + 1].at : undefined).trim() }))
  if (parts.length === 0) return shape
  let complete = balanced(sql)
  const pieces: string[] = [shape.on]
  for (const part of parts) {
    if (part.matched) {
      const set = /^UPDATE\s+SET\s+/i.exec(part.body)
      if (!set) {
        complete = false
        continue
      }
      let body = part.body.slice(set[0].length)
      const del = topIndex(body, 'DELETE')
      if (del >= 0) {
        const w = /^DELETE\s+WHERE\s+([\s\S]+)$/i.exec(body.slice(del))
        shape.deleteWhere = w ? w[1].trim() : null
        if (!w) complete = false
        body = body.slice(0, del)
      }
      const where = topIndex(body, 'WHERE')
      if (where >= 0) {
        shape.updateWhere = body.slice(where + 5).trim() || null
        if (!shape.updateWhere) complete = false
        body = body.slice(0, where)
      }
      for (const item of splitTop(body)) {
        const eq = item.indexOf('=')
        const column = eq > 0 ? item.slice(0, eq).trim().split('.').pop() ?? '' : ''
        const expr = eq > 0 ? item.slice(eq + 1).trim() : ''
        if (!column || !expr) complete = false
        else shape.sets.push({ column, expr })
      }
      if (shape.sets.length === 0) complete = false
      pieces.push(...shape.sets.map((s) => s.expr), shape.updateWhere ?? '', shape.deleteWhere ?? '')
    } else {
      const ins = /^INSERT\s*/i.exec(part.body)
      if (!ins) {
        complete = false
        continue
      }
      let j = ins[0].length
      if (part.body[j] === '(') {
        const cols = parens(part.body, j)
        if (!cols) {
          complete = false
          continue
        }
        shape.insertColumns = splitTop(cols.inner).map((c) => c.split('.').pop() ?? c)
        j = cols.end
      }
      const v = /^\s*VALUES\s*/i.exec(part.body.slice(j))
      const vals = v ? parens(part.body, j + v[0].length) : null
      if (!vals) {
        complete = false
        continue
      }
      shape.insertValues = splitTop(vals.inner)
      const w = /^\s*WHERE\s+([\s\S]+)$/i.exec(part.body.slice(vals.end))
      if (w) shape.insertWhere = w[1].trim()
      else if (part.body.slice(vals.end).trim()) complete = false
      pieces.push(...shape.insertValues, shape.insertWhere ?? '')
    }
  }
  shape.complete = complete && shape.target.kind === 'table'
  shape.blocked = blocked(pieces.join(' ')) ?? (shape.sourceSubquery ? blocked(shape.sourceSubquery) : null)
  return shape
}

export function readInsertMulti(text: string, tables: TableInfo[], blocked: (s: string) => string | null): InsertMultiShape | null {
  const sql = text.trim().replace(/;\s*$/, '').trim()
  const head = /^INSERT\s+(ALL|FIRST)\b\s*/i.exec(sql)
  if (!head) return null
  const mode = head[1].toUpperCase() as 'ALL' | 'FIRST'
  const shape: InsertMultiShape = { state: 'insertMulti', sql, mode, select: '', branches: [], complete: false, blocked: null }
  // 마지막 INTO 뒤에서 SELECT(또는 WITH)가 시작한다.
  const body = sql.slice(head[0].length)
  const lastInto = lastTopIndex(body, 'INTO')
  const selAt = Math.min(...['SELECT', 'WITH'].map((w) => topIndex(body, w, lastInto < 0 ? 0 : lastInto)).filter((n) => n >= 0))
  const clauses = Number.isFinite(selAt) ? body.slice(0, selAt) : body
  shape.select = Number.isFinite(selAt) ? body.slice(selAt).trim() : ''
  let when: string | null = null
  let inElse = false
  let i = 0
  let ok = true
  while (i < clauses.length) {
    const rest = clauses.slice(i)
    const space = /^\s+/.exec(rest)
    if (space) {
      i += space[0].length
      continue
    }
    if (/^WHEN\b/i.test(rest)) {
      const then = topIndex(rest, 'THEN')
      if (then < 0) {
        ok = false
        break
      }
      when = rest.slice(4, then).trim()
      inElse = false
      i += then + 4
      continue
    }
    if (/^ELSE\b/i.test(rest)) {
      when = null
      inElse = true
      i += 4
      continue
    }
    const into = new RegExp(String.raw`^INTO\s+${NAME}\s*`, 'i').exec(rest)
    if (!into) {
      ok = false
      break
    }
    let j = into[0].length
    let columns: string[] = []
    if (rest[j] === '(') {
      const p = parens(rest, j)
      if (!p) {
        ok = false
        break
      }
      columns = splitTop(p.inner)
      j = p.end
    }
    let values: string[] = []
    const v = /^\s*VALUES\s*/i.exec(rest.slice(j))
    if (v) {
      const p = parens(rest, j + v[0].length)
      if (!p) {
        ok = false
        break
      }
      values = splitTop(p.inner)
      j = p.end
    }
    shape.branches.push({ when, else: inElse, table: slotOf(into[1], tables), columns, values })
    i += j
  }
  const lastWord = /(\w+)\s*$/.exec(shape.select)?.[1]?.toUpperCase()
  shape.complete =
    ok &&
    shape.branches.length > 0 &&
    shape.branches.every((b) => b.table.kind === 'table') &&
    /^(SELECT|WITH)\b/i.test(shape.select) &&
    / FROM /i.test(` ${shape.select} `) &&
    balanced(shape.select) &&
    !['FROM', 'WHERE', 'AND', 'OR', 'SELECT', 'BY', 'JOIN', 'ON'].includes(lastWord ?? '')
  shape.blocked = blocked([shape.select, ...shape.branches.flatMap((b) => [b.when ?? '', ...b.values])].join(' '))
  return shape
}
