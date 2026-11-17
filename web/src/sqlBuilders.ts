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

type Named = { name: string; alias: string | null }

/**
 * 찾아 둔 관계로 ON 조건 예를 만든다. 기준 테이블 컬럼을 앞에 쓴다. 관계가 없으면 null.
 */
export function onExample(base: Named, join: Named, relations: Relation[]): string | null {
  const call = (t: Named) => t.alias ?? ident(t.name)
  for (const r of relations) {
    if (r.from.table === base.name && r.to.table === join.name) {
      return `ON ${call(base)}.${ident(r.from.column)} = ${call(join)}.${ident(r.to.column)}`
    }
    if (r.to.table === base.name && r.from.table === join.name) {
      return `ON ${call(base)}.${ident(r.to.column)} = ${call(join)}.${ident(r.from.column)}`
    }
  }
  return null
}

type Sample = { columns: string[]; rows: (string | number | boolean | null)[][] }

/**
 * WHERE 예를 대표 행 값으로 만든다. 숫자 컬럼(가능하면 id가 아닌 것)은 가운데 값 이상,
 * 없으면 첫 글자 컬럼의 첫 값과 같음.
 */
export function whereExample(call: string, sample: Sample): string {
  if (sample.rows.length === 0) return `WHERE ${call}.컬럼 = 값`
  const numeric = sample.columns
    .map((name, i) => ({ name, i }))
    .filter(({ i }) => sample.rows.every((r) => r[i] === null || typeof r[i] === 'number') && sample.rows.some((r) => r[i] !== null))
  const pick = numeric.find((c) => !/(^|_)ID$/i.test(c.name)) ?? numeric[0]
  if (pick) {
    const values = sample.rows.map((r) => r[pick.i]).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b)
    return `WHERE ${call}.${ident(pick.name)} >= ${values[Math.floor((values.length - 1) / 2)]}`
  }
  const text = sample.columns.findIndex((_, i) => typeof sample.rows[0][i] === 'string')
  if (text < 0) return `WHERE ${call}.컬럼 = 값`
  const value = String(sample.rows[0][text]).replace(/'/g, "''")
  return `WHERE ${call}.${ident(sample.columns[text])} = '${value}'`
}
