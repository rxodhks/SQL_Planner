import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import type { Relation, TableInfo } from './api'
import { sqlCompletions, statementTables } from './completion'

const tables: TableInfo[] = [
  { name: 'EMP', columns: [{ name: 'EMP_ID', type: 'NUMBER' }, { name: 'NAME', type: 'VARCHAR2' }, { name: 'DEPT_ID', type: 'NUMBER' }] },
  { name: 'DEPT', columns: [{ name: 'DEPT_ID', type: 'NUMBER' }, { name: 'DNAME', type: 'VARCHAR2' }] },
  { name: 'SALE', columns: [{ name: 'SALE_ID', type: 'NUMBER' }, { name: 'EMP_ID', type: 'NUMBER' }] },
  { name: 'GRADE', columns: [{ name: 'LO', type: 'NUMBER' }] },
]
const relations: Relation[] = [
  { id: 'r1', from: { table: 'EMP', column: 'DEPT_ID' }, to: { table: 'DEPT', column: 'DEPT_ID' }, kind: 'DECLARED', matchRate: null },
  { id: 'r2', from: { table: 'SALE', column: 'EMP_ID' }, to: { table: 'EMP', column: 'EMP_ID' }, kind: 'INFERRED', matchRate: 1 },
]

/** |가 커서 자리 */
function complete(text: string, engine = 'H2', explicit = true): CompletionResult | null {
  const pos = text.indexOf('|')
  const doc = text.replace('|', '')
  const state = EditorState.create({ doc, selection: { anchor: pos } })
  const source = sqlCompletions(() => ({ tables, relations, engine }))
  return source(new CompletionContext(state, pos, explicit)) as CompletionResult | null
}
const labels = (r: CompletionResult | null) => (r?.options ?? []).map((o) => o.label)

describe('statementTables', () => {
  it('FROM 목록과 JOIN의 테이블·별칭을 찾는다(AS, 쉼표, 따옴표 이름, 대소문자)', () => {
    expect(statementTables('SELECT * FROM emp e, "DEPT" AS d LEFT JOIN sale s ON 1=1 WHERE x')).toEqual([
      { name: 'emp', alias: 'e' },
      { name: 'DEPT', alias: 'd' },
      { name: 'sale', alias: 's' },
    ])
  })
  it('인라인 뷰와 문자열 안의 FROM은 테이블로 보지 않는다', () => {
    expect(statementTables("SELECT 'from x' FROM (SELECT * FROM dept) v JOIN emp ON 1=1")).toEqual([
      { name: 'dept', alias: null },
      { name: 'emp', alias: null },
    ])
  })
  it('UPDATE·INSERT INTO·DELETE FROM의 테이블', () => {
    expect(statementTables('UPDATE emp e SET e.name = 1')).toEqual([{ name: 'emp', alias: 'e' }])
    expect(statementTables('INSERT INTO dept (dept_id) VALUES (1)')).toEqual([{ name: 'dept', alias: null }])
  })
})

describe('sqlCompletions', () => {
  it('별칭 뒤 점: 그 테이블의 컬럼과 타입(소문자 별칭·테이블 이름도)', () => {
    const r = complete('SELECT e.| FROM emp e')
    expect(labels(r)).toEqual(['EMP_ID', 'NAME', 'DEPT_ID'])
    expect(r?.options[0].detail).toBe('NUMBER')
    expect(labels(complete('SELECT dept.d| FROM dept'))).toEqual(['DEPT_ID', 'DNAME'])
  })

  it('FROM 뒤에는 테이블 이름', () => {
    expect(labels(complete('SELECT * FROM |'))).toEqual(['DEPT', 'EMP', 'GRADE', 'SALE'])
    expect(labels(complete('SELECT * FROM emp, |'))).toContain('DEPT')
  })

  it('JOIN 뒤에는 이미 쓴 테이블과 관계 있는 테이블을 앞에, 관계를 설명으로', () => {
    const r = complete('SELECT * FROM emp e JOIN |')!
    const sorted = [...r.options].sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0))
    expect(sorted.slice(0, 2).map((o) => o.label).sort()).toEqual(['DEPT', 'SALE'])
    expect(r.options.find((o) => o.label === 'DEPT')?.detail).toBe('관계: EMP.DEPT_ID = DEPT.DEPT_ID')
    // 셀프 조인도 있으니 이미 쓴 테이블도 남긴다(앞에 오지만 않게)
    expect(r.options.find((o) => o.label === 'EMP')?.boost).toBe(0)
  })

  it('ON 뒤에는 관계로 찾은 조건 전체를 맨 앞에(별칭으로)', () => {
    const r = complete('SELECT * FROM emp e LEFT JOIN dept d ON |')!
    expect(r.options[0]).toMatchObject({ label: 'e.DEPT_ID = d.DEPT_ID', boost: 99 })
    // 세 번째 테이블은 앞의 모든 테이블과의 관계를 본다(앞 테이블 컬럼을 먼저)
    const r3 = complete('SELECT * FROM dept d JOIN emp e ON e.dept_id = d.dept_id JOIN sale s ON |')!
    expect(r3.options[0].label).toBe('e.EMP_ID = s.EMP_ID')
  })

  it('그 밖의 자리에서는 문장에 쓴 테이블의 컬럼, 이름이 겹치면 별칭을 붙여 나눈다', () => {
    const r = complete('SELECT | FROM emp e JOIN dept d ON e.dept_id = d.dept_id')
    const l = labels(r)
    expect(l).toEqual(expect.arrayContaining(['EMP_ID', 'NAME', 'DNAME', 'e.DEPT_ID', 'd.DEPT_ID', 'e', 'd']))
    expect(l).not.toContain('DEPT_ID')
    expect(l).not.toContain('SALE_ID')
    expect(r?.options.find((o) => o.label === 'NAME')?.detail).toBe('EMP · VARCHAR2')
  })

  it('쓰는 중인 단어부터 바꾸고, 이어서 쳐도 다시 묻지 않게 한다', () => {
    const r = complete('SELECT * FROM emp WHERE na|')!
    expect(r.from).toBe('SELECT * FROM emp WHERE '.length)
    expect(r.validFor).toBeInstanceOf(RegExp)
  })

  it('따옴표가 필요한 이름은 따옴표로 넣고, DuckDB는 소문자 이름을 그대로 넣는다', () => {
    const odd: TableInfo[] = [{ name: 'order items', columns: [{ name: 'qty', type: 'INTEGER' }] }]
    const state = EditorState.create({ doc: 'SELECT * FROM ', selection: { anchor: 14 } })
    const h2 = sqlCompletions(() => ({ tables: odd, relations: [], engine: 'H2' }))(new CompletionContext(state, 14, true)) as CompletionResult
    expect(h2.options[0]).toMatchObject({ label: 'order items', apply: '"order items"' })
    const lower: TableInfo[] = [{ name: 'orders', columns: [] }]
    const duck = sqlCompletions(() => ({ tables: lower, relations: [], engine: 'DUCKDB' }))(new CompletionContext(state, 14, true)) as CompletionResult
    expect(duck.options[0].apply ?? duck.options[0].label).toBe('orders')
    const h2Lower = sqlCompletions(() => ({ tables: lower, relations: [], engine: 'H2' }))(new CompletionContext(state, 14, true)) as CompletionResult
    expect(h2Lower.options[0].apply).toBe('"orders"')
  })

  it('문자열이나 주석 안, 테이블 정보가 없을 때는 제안하지 않는다', () => {
    expect(complete("SELECT * FROM emp WHERE name = 'na|")).toBeNull()
    expect(complete('SELECT * FROM emp -- e.|')).toBeNull()
    const state = EditorState.create({ doc: 'SELECT * FROM ', selection: { anchor: 14 } })
    expect(sqlCompletions(() => null)(new CompletionContext(state, 14, true))).toBeNull()
  })

  it('띄어쓰기만 하면 저절로 열리지 않는다(Enter로 줄을 바꾸다 제안이 들어가지 않게). 점 뒤나 글자를 치면 열린다', () => {
    expect(complete('SELECT * FROM emp e JOIN dept d ON |', 'H2', false)).toBeNull()
    expect(complete('SELECT * FROM |', 'H2', false)).toBeNull()
    expect(labels(complete('SELECT * FROM emp e JOIN dept d ON e|', 'H2', false))[0]).toBe('e.DEPT_ID = d.DEPT_ID')
    expect(labels(complete('SELECT e.| FROM emp e', 'H2', false))).toContain('NAME')
  })

  it('이미 친 낱말과 똑같은 제안은 빼서, 별칭 하나를 쳤을 때 관계 조건이 맨 위에 오게 한다', () => {
    const l = labels(complete('SELECT * FROM emp e JOIN dept d ON e|', 'H2', false))
    expect(l).not.toContain('e')
    expect(l).toContain('d')
  })

  it('여러 문장 중 커서가 있는 문장만 본다', () => {
    expect(labels(complete('SELECT * FROM dept;\nSELECT | FROM sale'))).toEqual(expect.arrayContaining(['SALE_ID', 'EMP_ID']))
    expect(labels(complete('SELECT * FROM dept;\nSELECT | FROM sale'))).not.toContain('DNAME')
  })
})
