import { describe, expect, it } from 'vitest'
import { formatSql, sameMeaning } from './format'

describe('formatSql', () => {
  it('절마다 줄을 나누고 들여 쓴다(키워드 대소문자는 그대로)', () => {
    expect(formatSql('select a.id, b.name from orders a join customers b on a.cid=b.id where a.x = 1', 'ORACLE')).toEqual({
      text: 'select\n  a.id,\n  b.name\nfrom\n  orders a\n  join customers b on a.cid = b.id\nwhere\n  a.x = 1',
    })
  })
  it('문자열 안의 공백과 주석은 건드리지 않는다', () => {
    const r = formatSql("select 'a  b' as x -- 메모\nfrom dual", 'ORACLE')
    expect('text' in r && r.text).toBe("select\n  'a  b' as x -- 메모\nfrom\n  dual")
  })
  it('DuckDB 문법(PIVOT)도 그 DB의 규칙으로', () => {
    const r = formatSql('pivot t on y using sum(v)', 'DUCKDB')
    expect('text' in r).toBe(true)
  })
  it('읽지 못하는 글은 정렬하지 않고 이유를 알린다', () => {
    const r = formatSql("select 'unterminated from dual", 'ORACLE')
    expect('error' in r && r.error).toMatch(/^정렬하지 않았습니다: /)
  })
  it('이미 정렬된 글은 그대로', () => {
    const once = formatSql('select 1 from dual', 'ORACLE')
    expect('text' in once).toBe(true)
    if ('text' in once) expect(formatSql(once.text, 'ORACLE')).toEqual(once)
  })
})

describe('sameMeaning: 정렬이 뜻을 바꾸지 않았는지', () => {
  it('단어 사이 공백이 사라지면 다르다(select a → selecta)', () => {
    expect(sameMeaning('select a from t', 'selecta from t')).toBe(false)
  })
  it('공백이 들어가거나 빠진 것만 다르면 같다', () => {
    expect(sameMeaning('select a,b from t', 'select\n  a, b\nfrom\n  t')).toBe(true)
    expect(sameMeaning('x=1', 'x = 1')).toBe(true)
  })
  it('문자열 안 공백이 바뀌면 다르다', () => {
    expect(sameMeaning("select 'a  b' from t", "select 'a b' from t")).toBe(false)
  })
  it('따옴표 이름 안 공백이 바뀌면 다르다', () => {
    expect(sameMeaning('select "My  Col" from t', 'select "My Col" from t')).toBe(false)
  })
  it('오라클 q 문자열 안도 그대로여야 한다', () => {
    expect(sameMeaning("select q'[it's  ok]' from t", "select q'[it's ok]' from t")).toBe(false)
    expect(sameMeaning("select q'[it's  ok]' from t", "select\n  q'[it's  ok]'\nfrom t")).toBe(true)
  })
  it('-- 주석 뒤 줄바꿈이 사라져 코드가 주석 안으로 들어가면 다르다', () => {
    expect(sameMeaning('select 1 -- c\nfrom dual', 'select 1 -- c from dual')).toBe(false)
  })
  it('대소문자가 바뀌면 다르다(정렬은 대소문자를 바꾸지 않는다)', () => {
    expect(sameMeaning('select a from t', 'SELECT a FROM t')).toBe(false)
  })
})
