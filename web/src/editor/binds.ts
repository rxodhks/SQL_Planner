/**
 * 바인드 변수(:이름). SQL*Plus의 VARIABLE로 선언하면 값이 남고(블록이 바꾸면 돌려받는다), 선언하지 않으면 SQL Developer처럼 실행할 때 값을 묻는다.
 * 값은 글에 붙여 넣지 않고 DB에 바인드 값으로 넘긴다: SQL은 :이름 자리마다 ?, PL/SQL은 이름마다 지역 변수 하나를 둔다.
 */

export type BindType = string
export type BindVar = { type: BindType; value: unknown }
export type BindParam = { type: string; value: unknown; out: boolean }

const NAME = /[\p{L}\p{N}_$#]/u
const PROGRAM = /^\s*(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*CREATE\b/i

/** 글에서 바인드 변수 자리(문자열·따옴표 이름·주석·:= 대입은 빼고). 프로그램을 만드는 문장이면 없음 */
export function bindRefs(sql: string): { name: string; at: number; length: number }[] {
  if (PROGRAM.test(sql)) return []
  const out: { name: string; at: number; length: number }[] = []
  let i = 0
  const n = sql.length
  while (i < n) {
    const c = sql[i]
    if ((c === 'q' || c === 'Q') && sql[i + 1] === "'" && !NAME.test(sql[i - 1] ?? '')) {
      const open = sql[i + 2]
      const close = ({ '[': ']', '(': ')', '{': '}', '<': '>' } as Record<string, string>)[open] ?? open
      const end = sql.indexOf(close + "'", i + 3)
      i = end < 0 ? n : end + 2
      continue
    }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n && !(sql[j] === c && sql[j + 1] !== c)) j += sql[j] === c ? 2 : 1
      i = j + 1
      continue
    }
    if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i)
      i = end < 0 ? n : end
      continue
    }
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? n : end + 2
      continue
    }
    if (c === ':' && sql[i + 1] !== '=' && sql[i - 1] !== ':' && !NAME.test(sql[i - 1] ?? '') && NAME.test(sql[i + 1] ?? '')) {
      let j = i + 1
      while (j < n && NAME.test(sql[j])) j++
      out.push({ name: sql.slice(i + 1, j), at: i, length: j - i })
      i = j
      continue
    }
    i++
  }
  return out
}

/** 선언한 타입을 PL/SQL 지역 변수 타입으로 */
const local = (type: string) => (type.toUpperCase() === 'REFCURSOR' ? 'SYS_REFCURSOR' : type)

/**
 * 바인드 변수를 DB에 넘길 모양으로. vars: VARIABLE로 선언한 것(이름은 대문자), asked: 선언하지 않아 실행할 때 받은 값(글자).
 * outs: PL/SQL이 끝난 뒤 돌려받는 값이 어느 선언 변수의 것인지(순서대로).
 */
export function prepareBinds(
  sql: string,
  kind: 'sql' | 'plsql',
  vars: ReadonlyMap<string, BindVar>,
  asked: ReadonlyMap<string, string>,
): { sql: string; params: BindParam[]; outs: string[] } {
  const refs = bindRefs(sql)
  if (refs.length === 0) return { sql, params: [], outs: [] }
  const valueOf = (key: string): { type: string; value: unknown; declared: boolean } => {
    const v = vars.get(key)
    if (v) return { type: v.type, value: v.value, declared: true }
    const text = asked.get(key) ?? ''
    return { type: 'VARCHAR2', value: text === '' ? null : text, declared: false }
  }
  const baseType = (t: string) => t.toUpperCase().replace(/\s*\(.*$/, '')
  if (kind === 'sql') {
    let out = ''
    let from = 0
    const params: BindParam[] = []
    for (const r of refs) {
      out += sql.slice(from, r.at) + '?'
      from = r.at + r.length
      const v = valueOf(r.name.toUpperCase())
      params.push({ type: baseType(v.type), value: v.value, out: false })
    }
    return { sql: out + sql.slice(from), params, outs: [] }
  }
  // PL/SQL: 이름마다 지역 변수 하나. 감싸는 글은 첫 줄과 마지막 줄에만 붙여 컴파일 오류의 줄 번호가 그대로 맞게 한다
  const order: string[] = []
  for (const r of refs) if (!order.includes(r.name.toUpperCase())) order.push(r.name.toUpperCase())
  const slot = (key: string) => `sqlp_b${order.indexOf(key) + 1}`
  let body = ''
  let from = 0
  for (const r of refs) {
    body += sql.slice(from, r.at) + slot(r.name.toUpperCase())
    from = r.at + r.length
  }
  body += sql.slice(from)
  const params: BindParam[] = []
  const decls: string[] = []
  const outs: string[] = []
  for (const key of order) {
    const v = valueOf(key)
    const t = v.declared ? v.type : 'VARCHAR2(32767)'
    if (baseType(t) === 'REFCURSOR') {
      decls.push(`${slot(key)} ${local(t)};`)
    } else {
      decls.push(`${slot(key)} ${local(t)} := ?;`)
      params.push({ type: baseType(t), value: v.value, out: false })
    }
  }
  const tail: string[] = []
  for (const key of order) {
    const v = valueOf(key)
    if (!v.declared) continue
    tail.push(`? := ${slot(key)};`)
    params.push({ type: baseType(v.type), value: null, out: true })
    outs.push(key)
  }
  const text = `DECLARE ${decls.join(' ')} BEGIN ${body.replace(/\s+$/, '')}${tail.length ? ' ' + tail.join(' ') : ''} END;`
  return { sql: text, params, outs }
}

const TYPES = ['NUMBER', 'VARCHAR2', 'CHAR', 'NCHAR', 'NVARCHAR2', 'CLOB', 'NCLOB', 'BINARY_FLOAT', 'BINARY_DOUBLE', 'REFCURSOR']

export type VariableCommand =
  | { kind: 'declare'; name: string; type: string }
  | { kind: 'show'; name: string }
  | { kind: 'list' }
  | { kind: 'error'; message: string }

/** VARIABLE(VAR) 명령 */
export function variableCommand(text: string): VariableCommand | null {
  const m = /^VAR(?:IABLE)?(?:\s+([\p{L}\p{N}_$#]+)(?:\s+(.+?))?)?\s*;?\s*$/isu.exec(text.trim())
  if (!m) return null
  if (!m[1]) return { kind: 'list' }
  const name = m[1].toUpperCase()
  if (!m[2]) return { kind: 'show', name }
  const raw = m[2].trim().toUpperCase().replace(/\s+/g, '')
  const base = raw.replace(/\(.*$/, '')
  if (!TYPES.includes(base)) {
    return { kind: 'error', message: `VARIABLE: ${base} 타입은 바인드 변수로 쓸 수 없습니다(${TYPES.join('·')})` }
  }
  // SQL*Plus처럼 길이를 쓰지 않은 글자 타입은 1
  const type = ['VARCHAR2', 'CHAR', 'NCHAR', 'NVARCHAR2'].includes(base) && !raw.includes('(') ? `${base}(1)` : raw
  return { kind: 'declare', name, type }
}

/** PRINT 명령이면 보여 줄 이름들(없으면 모두), 아니면 null */
export function printCommand(text: string): string[] | null {
  const m = /^PRI(?:NT)?(?:\s+(.*?))?\s*;?\s*$/is.exec(text.trim())
  if (!m) return null
  return (m[1] ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((n) => n.replace(/^:/, '').toUpperCase())
}

export type AcceptCommand = { name: string; type: string; initial: string; prompt: string | null; hide: boolean }

/** ACCEPT 이름 [NUM[BER]|CHAR|DATE|BINARY_FLOAT|BINARY_DOUBLE] [DEF[AULT] 값] [PROMPT '글'|NOPR[OMPT]] [HIDE] */
export function acceptCommand(text: string): AcceptCommand | null {
  const m = /^ACC(?:EPT)?\s+([\p{L}\p{N}_$#]+)(.*)$/isu.exec(text.trim().replace(/;\s*$/, ''))
  if (!m) return null
  let rest = m[2]
  const take = (re: RegExp) => {
    const hit = re.exec(rest)
    if (hit) rest = rest.slice(0, hit.index) + ' ' + rest.slice(hit.index + hit[0].length)
    return hit
  }
  const unquote = (s: string) => (/^'.*'$|^".*"$/s.test(s) ? s.slice(1, -1) : s)
  const prompt = take(/\bPROMPT\s+('(?:[^']|'')*'|"[^"]*"|\S+)/i)
  const def = take(/\bDEF(?:AULT)?\s+('(?:[^']|'')*'|"[^"]*"|\S+)/i)
  const hide = !!take(/\bHIDE\b/i)
  take(/\bNOPR(?:OMPT)?\b/i)
  const type = take(/\b(NUM(?:BER)?|CHAR|DATE|BINARY_FLOAT|BINARY_DOUBLE)\b/i)
  const t = type ? type[1].toUpperCase() : 'CHAR'
  return {
    name: m[1],
    type: t.startsWith('NUM') ? 'NUMBER' : t,
    initial: def ? unquote(def[1]) : '',
    prompt: prompt ? unquote(prompt[1]) : null,
    hide,
  }
}
