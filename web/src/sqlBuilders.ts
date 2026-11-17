import type { Relation } from './api'

/** 대문자·한글·숫자·_로만 된 이름은 그대로, 그 외(소문자, 공백 등)는 큰따옴표로 감싼다. */
function ident(name: string): string {
  return /^[A-Z가-힣_][A-Z0-9가-힣_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`
}

function aliasFor(table: string, taken: Set<string>): string {
  const first = table.trim().charAt(0).toLowerCase()
  const base = /[a-z]/.test(first) ? first : 't'
  let alias = base
  for (let n = 2; taken.has(alias); n++) alias = `${base}${n}`
  taken.add(alias)
  return alias
}

/** 관계 하나로 JOIN 쿼리를 만든다. 참조하는 쪽에서 시작하는 LEFT JOIN이라 짝 없는 행이 NULL로 보인다. */
export function joinSql(r: Relation): string {
  const taken = new Set<string>()
  const a = aliasFor(r.from.table, taken)
  const b = aliasFor(r.to.table, taken)
  return [
    'SELECT *',
    `FROM ${ident(r.from.table)} ${a}`,
    `LEFT JOIN ${ident(r.to.table)} ${b} ON ${a}.${ident(r.from.column)} = ${b}.${ident(r.to.column)}`,
  ].join('\n')
}
