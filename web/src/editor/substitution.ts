/**
 * SQL*Plus·SQL Developer의 치환 변수(&이름, &&이름). 오라클 SQL 문법이 아니라 도구가 보내기 전에 글을 바꾸는 기능이다.
 * - &이름: 나올 때마다 값을 묻는다. &&이름: 한 번 묻고 같은 이름에 다시 쓰며, 이후를 위해 정의해 둔다.
 * - 정의된 이름(DEFINE, &&)은 묻지 않고 그 값을 쓴다. 이름은 대소문자를 가리지 않는다.
 * - 이름 뒤의 마침표는 이름의 끝을 뜻하고 지워진다(&tab._2).
 * - 오라클 도구처럼 따옴표 안에서도 바꾼다. 바꾸고 싶지 않으면 SET DEFINE OFF.
 */

export type Ask = { name: string; sticky: boolean; nth: number }

const REF = /(&&?)([\p{L}\p{N}_$#]+)(\.)?/gu

export function planSubstitution(sql: string, defined: ReadonlyMap<string, string>) {
  const refs = [...sql.matchAll(REF)].map((m) => ({
    at: m.index,
    length: m[0].length,
    name: m[2],
    key: m[2].toUpperCase(),
    sticky: m[1] === '&&',
  }))
  // 무엇을 물을지: 정의된 이름은 묻지 않고, &&는 이름마다 한 번, &는 나올 때마다
  const asks: Ask[] = []
  const slot: (number | null)[] = []
  const stickySlot = new Map<string, number>()
  const seen = new Map<string, number>()
  for (const r of refs) {
    if (defined.has(r.key)) {
      slot.push(null)
      continue
    }
    // &&로 이미 물은 이름은 다시 묻지 않는다(뒤에서 &로 써도 SQL*Plus처럼 정의된 값으로 본다)
    if (stickySlot.has(r.key)) {
      slot.push(stickySlot.get(r.key)!)
      continue
    }
    const nth = (seen.get(r.key) ?? 0) + 1
    seen.set(r.key, nth)
    asks.push({ name: r.name, sticky: r.sticky, nth })
    slot.push(asks.length - 1)
    if (r.sticky) stickySlot.set(r.key, asks.length - 1)
  }

  /** 물은 순서대로 받은 값으로 바꾼 글과, 이후에 쓸 정의(&&로 받은 값 포함) */
  function apply(answers: readonly string[]): { sql: string; defined: Map<string, string> } {
    const next = new Map(defined)
    for (const [key, i] of stickySlot) next.set(key, answers[i] ?? '')
    let out = ''
    let from = 0
    refs.forEach((r, i) => {
      const s = slot[i]
      out += sql.slice(from, r.at) + (s === null ? defined.get(r.key)! : (answers[s] ?? ''))
      from = r.at + r.length
    })
    return { sql: out + sql.slice(from), defined: next }
  }

  return { asks, apply }
}

/** 문장에 있는 치환 변수 이름(중복 없이, 처음 쓴 그대로) */
export function substitutionNames(sql: string): string[] {
  const seen = new Map<string, string>()
  for (const m of sql.matchAll(REF)) if (!seen.has(m[2].toUpperCase())) seen.set(m[2].toUpperCase(), m[2])
  return [...seen.values()]
}

export type DefineCommand =
  | { kind: 'define'; name: string; value: string }
  | { kind: 'show'; name: string }
  | { kind: 'undefine'; names: string[] }
  | { kind: 'switch'; on: boolean }

/** DEFINE·UNDEFINE·SET DEFINE 명령이면 그 뜻, 아니면 null */
export function defineCommand(text: string): DefineCommand | null {
  const t = text.trim().replace(/;\s*$/, '')
  let m = /^DEF(?:INE)?\s+([\p{L}\p{N}_$#]+)\s*=\s*(.*)$/isu.exec(t)
  if (m) {
    const raw = m[2].trim()
    const value = /^'.*'$|^".*"$/s.test(raw) ? raw.slice(1, -1) : raw
    return { kind: 'define', name: m[1].toUpperCase(), value }
  }
  m = /^DEF(?:INE)?\s+([\p{L}\p{N}_$#]+)$/iu.exec(t)
  if (m) return { kind: 'show', name: m[1].toUpperCase() }
  m = /^UNDEF(?:INE)?\s+(.+)$/iu.exec(t)
  if (m) return { kind: 'undefine', names: m[1].trim().split(/\s+/).map((n) => n.toUpperCase()) }
  m = /^SET\s+DEF(?:INE)?\s+(ON|OFF)$/i.exec(t)
  if (m) return { kind: 'switch', on: m[1].toUpperCase() === 'ON' }
  return null
}
