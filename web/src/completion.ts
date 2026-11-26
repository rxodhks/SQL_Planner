import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete'
import type { Relation, TableInfo } from './api'
import { pieceAt } from './script'

/** 자동완성에 쓰는 지금 DB의 정보. 연결 전이면 null. */
export type CompletionData = { tables: TableInfo[]; relations: Relation[]; engine?: string } | null

type Tok = { v: string; up: string; quoted: boolean; punct: boolean; from: number; depth: number }

const WORD = /[A-Za-z0-9_$#가-힣]/
/** 별칭 자리에 와도 별칭이 아닌 단어 */
const NOT_ALIAS = new Set(
  ('WHERE JOIN LEFT RIGHT INNER FULL CROSS NATURAL OUTER ON USING GROUP ORDER HAVING UNION MINUS INTERSECT EXCEPT SET VALUES ' +
    'SELECT FETCH OFFSET LIMIT CONNECT START WITH PIVOT UNPIVOT FOR WINDOW QUALIFY RETURNING LATERAL PARTITION SAMPLE MODEL ' +
    'AS WHEN THEN ELSE END AND OR NOT DEFAULT FROM INTO UPDATE DELETE INSERT MERGE TABLE')
    .split(' '),
)
const TABLE_AFTER = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE', 'TABLE'])
const CLAUSES = new Set(['SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'SET', 'VALUES', 'ON', 'JOIN', 'BY', 'USING'])

/** 문자열·주석을 건너뛰고 낱말로 나눈다. open: 끝이 문자열이나 주석 안에서 끝나면 true. */
function tokenize(text: string): { toks: Tok[]; open: boolean } {
  const toks: Tok[] = []
  let depth = 0
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (/\s/.test(c)) {
      i++
    } else if (c === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i)
      if (nl < 0) return { toks, open: true }
      i = nl + 1
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2)
      if (close < 0) return { toks, open: true }
      i = close + 2
    } else if (c === "'") {
      let j = i + 1
      for (;;) {
        const q = text.indexOf("'", j)
        if (q < 0) return { toks, open: true }
        if (text[q + 1] === "'") j = q + 2
        else {
          i = q + 1
          break
        }
      }
    } else if (c === '"') {
      const q = text.indexOf('"', i + 1)
      if (q < 0) return { toks, open: true }
      const v = text.slice(i + 1, q)
      toks.push({ v, up: v, quoted: true, punct: false, from: i, depth })
      i = q + 1
    } else if (WORD.test(c)) {
      let j = i
      while (j < text.length && WORD.test(text[j])) j++
      const v = text.slice(i, j)
      toks.push({ v, up: v.toUpperCase(), quoted: false, punct: false, from: i, depth })
      i = j
    } else {
      if (c === ')') depth = Math.max(0, depth - 1)
      toks.push({ v: c, up: c, quoted: false, punct: true, from: i, depth })
      if (c === '(') depth++
      i++
    }
  }
  return { toks, open: false }
}

const isName = (t: Tok | undefined): t is Tok => !!t && !t.punct && (t.quoted || !NOT_ALIAS.has(t.up))

type TableRef = { name: string; alias: string | null; from: number }

function tableRefs(toks: Tok[]): TableRef[] {
  const refs: TableRef[] = []
  let inFromList = -1 // FROM 목록 안이면 그 깊이
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    const listContinues = t.v === ',' && t.depth === inFromList
    if (!t.punct && !t.quoted && !TABLE_AFTER.has(t.up) && CLAUSES.has(t.up) && t.depth <= inFromList) inFromList = -1
    if (!(!t.punct && !t.quoted && TABLE_AFTER.has(t.up)) && !listContinues) continue
    if (t.up === 'FROM') inFromList = t.depth
    if (t.up === 'JOIN') inFromList = t.depth
    let j = i + 1
    if (!isName(toks[j])) continue
    // 스키마.테이블이면 마지막 이름
    while (toks[j + 1]?.v === '.' && isName(toks[j + 2])) j += 2
    const name = toks[j].v
    let k = j + 1
    if (toks[k] && !toks[k].punct && !toks[k].quoted && toks[k].up === 'AS') k++
    const alias = isName(toks[k]) && toks[k].depth === t.depth ? toks[k].v : null
    refs.push({ name, alias, from: toks[i + 1].from })
    i = alias ? k : j
  }
  return refs
}

/** 문장에 쓴 테이블과 별칭(FROM 목록, JOIN, UPDATE, INSERT INTO). 인라인 뷰 자체는 빼고 그 안의 테이블은 넣는다. */
export function statementTables(sql: string): { name: string; alias: string | null }[] {
  return tableRefs(tokenize(sql).toks).map(({ name, alias }) => ({ name, alias }))
}

/** DB에 그대로 넣을 수 있는 이름. 오라클·H2는 대문자가 아닌 이름을 큰따옴표로, DuckDB는 소문자 이름도 그대로. */
function insertName(name: string, engine?: string): string {
  if (/^[A-Z_가-힣][A-Z0-9_$#가-힣]*$/.test(name)) return name
  if (engine === 'DUCKDB' && /^[a-z_가-힣][a-z0-9_$가-힣]*$/.test(name)) return name
  return `"${name.replace(/"/g, '""')}"`
}

function option(label: string, insert: string, rest: Omit<Completion, 'label' | 'apply'>): Completion {
  return insert === label ? { label, ...rest } : { label, apply: insert, ...rest }
}

/**
 * 테이블·컬럼 자동완성. 별칭 뒤 점에는 그 테이블 컬럼, FROM·JOIN 뒤에는 테이블(관계 있는 테이블을 앞에),
 * ON 뒤에는 관계로 찾은 조건, 그 밖에는 문장에 쓴 테이블의 컬럼을 제안한다. SQL 키워드 제안은 그대로 둔다.
 */
export function sqlCompletions(data: () => CompletionData): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const info = data()
    if (!info || info.tables.length === 0) return null
    const doc = context.state.doc.toString()
    const pos = context.pos
    const piece = pieceAt(doc, pos)
    const start = piece && pos >= piece.from ? (pos <= piece.end ? piece.from : piece.end) : 0
    const end = piece && pos <= piece.end && pos >= piece.from ? Math.max(piece.end, pos) : doc.length
    const statement = doc.slice(start, end)
    const at = pos - start
    const before = statement.slice(0, at)
    if (tokenize(before).open) return null

    const word = /[A-Za-z0-9_$#가-힣]*$/.exec(before)![0]
    const wordFrom = at - word.length
    const from = start + wordFrom
    const validFor = /^[A-Za-z0-9_$#가-힣]*$/
    const engine = info.engine
    const byName = (name: string) =>
      info.tables.find((t) => t.name === name) ?? info.tables.find((t) => t.name.toUpperCase() === name.toUpperCase())
    const refs = tableRefs(tokenize(statement).toks)
    const resolved = refs
      .map((r) => ({ ...r, table: byName(r.name) }))
      .filter((r): r is TableRef & { table: TableInfo } => !!r.table)
    const callOf = (r: { alias: string | null; table: TableInfo }) => r.alias ?? insertName(r.table.name, engine)

    // 별칭.컬럼 / 테이블.컬럼
    const head = before.slice(0, wordFrom)
    const qual = /(?:"([^"]+)"|([A-Za-z0-9_$#가-힣]+))\.$/.exec(head)
    if (qual) {
      const q = qual[1] ?? qual[2]
      const ref =
        resolved.find((r) => r.alias !== null && (r.alias === q || (!qual[1] && r.alias.toUpperCase() === q.toUpperCase()))) ??
        resolved.find((r) => r.alias === null && (r.table.name === q || (!qual[1] && r.table.name.toUpperCase() === q.toUpperCase())))
      const table = ref?.table ?? byName(q)
      if (!table) return null
      return {
        from,
        validFor,
        options: table.columns.map((c) => option(c.name, insertName(c.name, engine), { type: 'property', detail: c.type })),
      }
    }

    // 띄어쓰기만 하고는 저절로 열지 않는다: Enter로 줄을 바꾸다가 제안이 들어가지 않게(Ctrl+Space로는 연다)
    if (!word && !context.explicit) return null
    const prior = tokenize(head).toks
    const prev = prior[prior.length - 1]
    let lastClause: string | null = null
    for (let i = prior.length - 1; i >= 0; i--) {
      const t = prior[i]
      if (!t.punct && !t.quoted && (CLAUSES.has(t.up) || TABLE_AFTER.has(t.up))) {
        lastClause = t.up
        break
      }
    }
    const prevWord = prev && !prev.punct && !prev.quoted ? prev.up : null
    const earlier = resolved.filter((r) => r.from < wordFrom)

    // 테이블 자리
    if ((prevWord && TABLE_AFTER.has(prevWord)) || (prev?.v === ',' && lastClause === 'FROM')) {
      const used = new Set(earlier.map((r) => r.table.name))
      const related = new Map<string, string>()
      if (prevWord === 'JOIN' || prev?.v === ',') {
        for (const r of info.relations) {
          const text = `관계: ${r.from.table}.${r.from.column} = ${r.to.table}.${r.to.column}`
          if (used.has(r.from.table) && !used.has(r.to.table) && !related.has(r.to.table)) related.set(r.to.table, text)
          if (used.has(r.to.table) && !used.has(r.from.table) && !related.has(r.from.table)) related.set(r.from.table, text)
        }
      }
      const options = [...info.tables]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t) =>
          option(t.name, insertName(t.name, engine), {
            type: 'class',
            detail: related.get(t.name) ?? `${t.columns.length}개 컬럼`,
            boost: related.has(t.name) ? 10 : 0,
          }),
        )
      return { from, validFor, options }
    }

    if (resolved.length === 0) return null
    const options: Completion[] = []

    // ON 뒤: 방금 JOIN한 테이블과 앞 테이블들의 관계로 만든 조건(앞 테이블 컬럼을 먼저)
    if (prevWord === 'ON' && earlier.length >= 2) {
      const join = earlier[earlier.length - 1]
      for (const base of earlier.slice(0, -1)) {
        for (const r of info.relations) {
          const pairs: [string, string][] = []
          if (r.from.table === base.table.name && r.to.table === join.table.name) pairs.push([r.from.column, r.to.column])
          if (r.to.table === base.table.name && r.from.table === join.table.name) pairs.push([r.to.column, r.from.column])
          for (const [bc, jc] of pairs) {
            const label = `${callOf(base)}.${insertName(bc, engine)} = ${callOf(join)}.${insertName(jc, engine)}`
            if (!options.some((o) => o.label === label)) options.push({ label, type: 'text', detail: '관계로 찾은 조건', boost: 99 })
          }
        }
      }
    }

    // 문장에 쓴 테이블의 컬럼: 같은 이름이 둘 이상이면 별칭을 붙여 나눈다
    const seen = new Map<string, number>()
    for (const r of resolved) for (const c of r.table.columns) seen.set(c.name, (seen.get(c.name) ?? 0) + 1)
    const tablesSeen = new Set<TableInfo>()
    for (const r of resolved) {
      if (tablesSeen.has(r.table) && !r.alias) continue
      tablesSeen.add(r.table)
      const call = callOf(r)
      for (const c of r.table.columns) {
        const name = insertName(c.name, engine)
        const rest = { type: 'property', detail: `${r.table.name} · ${c.type}` }
        if ((seen.get(c.name) ?? 0) > 1) options.push(option(`${call}.${c.name}`, `${call}.${name}`, rest))
        else options.push(option(c.name, name, rest))
      }
      options.push({ label: call, type: 'variable', detail: r.alias ? `${r.table.name}의 별칭` : '테이블' })
    }
    // 이미 친 낱말과 똑같은 제안(별칭 e를 쳤는데 e)은 뺀다: 정확히 맞는 항목이 관계 조건보다 위로 올라가 Enter에 걸린다
    const typed = word.toUpperCase()
    return { from, validFor, options: options.filter((o) => o.label.toUpperCase() !== typed || o.label.includes('.')) }
  }
}
