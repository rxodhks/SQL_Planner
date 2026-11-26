import { describe, expect, it } from 'vitest'
import type { TableInfo } from '../api'
import { joinReady, readShape, subqueryKey, type QueryShape } from './queryShape'

const t = (name: string, ...cols: string[]): TableInfo => ({ name, columns: cols.map((c) => ({ name: c, type: 'VARCHAR' })) })
const ORDERS = t('ORDERS', 'ORDER_ID', 'CUSTOMER_ID', 'AMOUNT')
const CUSTOMERS = t('CUSTOMERS', 'CUSTOMER_ID', 'NAME')
const SALES = t('sales', 'id', 'customer_id')
const MIXED = t('My Table', 'Id')
const tables = [ORDERS, CUSTOMERS, SALES, MIXED]

/** 커서는 끝에 둔다. */
const read = (sql: string): QueryShape => readShape(sql, sql.length, tables)
const base = (sql: string) => {
  const s = read(sql)
  if (s.state !== 'select') throw new Error(`select가 아님: ${s.state}`)
  return s
}

describe('readShape: 입력 상태표', () => {
  it('FROM 전에는 비어 있다', () => {
    expect(read('')).toEqual({ state: 'empty' })
    expect(read('SELECT *')).toEqual({ state: 'empty' })
  })

  it('FROM 없이 값·함수만 고른 SELECT는 최종 결과를 DB에 묻는다(H2·DuckDB는 실행, 오라클은 DB가 오류를 낸다)', () => {
    for (const sql of [
      "SELECT 1 + 1 AS two, 'a' || 'b' AS ab",
      'SELECT CURRENT_DATE',
      "SELECT UPPER('x') AS u, CASE WHEN 1 = 1 THEN 'y' ELSE NULL END",
      'SELECT 1.25e2, -3',
      'SELECT (SELECT COUNT(*) FROM orders) AS n',
    ]) {
      expect(read(sql), sql).toEqual({ state: 'query', keyword: 'SELECT', with: null, result: { sql, complete: true, blocked: null } })
    }
  })

  it('FROM 없이 컬럼 이름 같은 것을 쓰면 아직 FROM을 쓰는 중으로 본다', () => {
    for (const sql of ['SELECT name', 'SELECT o.amount * 2', 'SELECT UPPER(name)', 'SELECT 1, "Name"', 'SELECT 1 +']) {
      expect(read(sql).state, sql).not.toBe('query')
    }
  })

  it('FROM만 쓰면 기준 테이블 자리가 기다린다', () => {
    expect(base('SELECT * FROM ').base).toEqual({ kind: 'waiting' })
  })

  it('FROM orders → ORDERS가 나타난다', () => {
    const s = base('SELECT * FROM orders')
    expect(s.base).toEqual({ kind: 'table', table: ORDERS, alias: null })
    expect(s.join).toBeNull()
    expect(s.note).toBeNull()
  })

  it('이름을 치는 중이면 typing, 목록에 없는 이름이면 unknown', () => {
    expect(base('SELECT * FROM ord').base).toEqual({ kind: 'typing', text: 'ord' })
    expect(base('SELECT * FROM dualx').base).toEqual({ kind: 'unknown', text: 'dualx' })
    expect(base('SELECT * FROM orders o LEFT JOIN cus').join?.table).toEqual({ kind: 'typing', text: 'cus' })
  })

  it('LEFT JOIN만 쓰면 조인할 테이블 자리가 열린다', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN')
    expect(s.base).toEqual({ kind: 'table', table: ORDERS, alias: 'o' })
    expect(s.join).toMatchObject({ kind: 'LEFT', how: 'ON', table: { kind: 'waiting' }, on: null, cond: null, issue: null })
  })

  it('LEFT만 쓴 상태는 아직 조인이 아니다', () => {
    expect(base('SELECT * FROM orders o LEFT').join).toBeNull()
  })

  it('LEFT JOIN customers → 조인 테이블이 들어오고 ON을 기다린다', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN customers c')
    expect(s.join).toMatchObject({ kind: 'LEFT', table: { kind: 'table', table: CUSTOMERS, alias: 'c' }, call: 'c', on: null, cond: null, issue: null })
  })

  it('ON 조건이 완성되면 양쪽 컬럼을 실제 이름으로 준다', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id')
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
    expect(s.note).toBeNull()
  })

  it('ON을 쓰는 중이면 on은 비어 있고 안내도 없다', () => {
    for (const sql of [
      'SELECT * FROM orders o LEFT JOIN customers c ON',
      'SELECT * FROM orders o LEFT JOIN customers c ON o.',
      'SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id =',
      'SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.cust',
    ]) {
      const s = base(sql)
      expect(s.join?.on, sql).toBeNull()
      expect(s.note, sql).toBeNull()
    }
  })

  it('조인 종류를 읽는다', () => {
    const kind = (sql: string) => base(`SELECT * FROM orders o ${sql} customers c`).join?.kind
    expect(kind('JOIN')).toBe('INNER')
    expect(kind('INNER JOIN')).toBe('INNER')
    expect(kind('LEFT OUTER JOIN')).toBe('LEFT')
    expect(kind('right join')).toBe('RIGHT')
    expect(kind('FULL OUTER JOIN')).toBe('FULL')
  })

  it('지우면 그 앞 상태로 돌아간다', () => {
    const full = 'SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id'
    expect(base(full.slice(0, full.indexOf(' ON'))).join?.on).toBeNull()
    expect(base(full.slice(0, full.indexOf(' LEFT'))).join).toBeNull()
  })
})

describe('readShape: 이름과 별칭', () => {
  it('AS 별칭과 테이블 이름 한정', () => {
    const s = base('SELECT * FROM orders AS o JOIN customers ON o.customer_id = customers.customer_id')
    expect(s.base).toEqual({ kind: 'table', table: ORDERS, alias: 'o' })
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
  })

  it('별칭 없이 테이블 이름으로만', () => {
    const s = base('SELECT * FROM orders LEFT JOIN customers ON orders.customer_id = customers.customer_id')
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
  })

  it('ON의 순서가 뒤집혀도 기준 테이블 컬럼이 left', () => {
    const s = base('SELECT * FROM customers c LEFT JOIN orders o ON o.customer_id = c.customer_id')
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
    const t2 = base('SELECT * FROM orders o JOIN customers c ON c.name = o.amount')
    expect(t2.join?.on).toEqual({ left: 'AMOUNT', right: 'NAME' })
  })

  it('한정자 없는 컬럼은 한쪽에만 있으면 그쪽으로', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON amount = name')
    expect(s.join?.on).toEqual({ left: 'AMOUNT', right: 'NAME' })
  })

  it('양쪽에 다 있는 컬럼을 한정자 없이 쓰면 안내', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON customer_id = customer_id')
    expect(s.join?.on).toBeNull()
    expect(s.note).toContain('CUSTOMER_ID')
  })

  it('소문자 테이블과 큰따옴표 이름', () => {
    expect(base('SELECT * FROM SALES').base).toMatchObject({ kind: 'table', table: SALES })
    expect(base('SELECT * FROM "My Table" m').base).toEqual({ kind: 'table', table: MIXED, alias: 'm' })
    expect(base('SELECT * FROM "ORDERS"').base).toMatchObject({ table: ORDERS })
    // 큰따옴표 이름은 대소문자가 정확해야 한다
    expect(base('SELECT * FROM "orders"').base).toEqual({ kind: 'unknown', text: 'orders' })
    expect(base('SELECT * FROM "My').base).toEqual({ kind: 'typing', text: 'My' })
  })

  it('스키마 이름이 붙어도 테이블을 찾는다', () => {
    expect(base('SELECT * FROM scott.orders o').base).toEqual({ kind: 'table', table: ORDERS, alias: 'o' })
  })
})

describe('readShape: 문장과 주석', () => {
  it('여러 문장 중 커서가 있는 문장만 읽는다', () => {
    const doc = 'SELECT * FROM orders;\nSELECT * FROM customers;'
    expect(readShape(doc, 5, tables)).toMatchObject({ base: { table: ORDERS } })
    expect(readShape(doc, doc.length - 3, tables)).toMatchObject({ base: { table: CUSTOMERS } })
    // 문장 끝 ; 뒤에 커서가 있어도 그 문장을 유지한다
    expect(readShape('SELECT * FROM orders;\n', 22, tables)).toMatchObject({ base: { table: ORDERS } })
  })

  it('주석과 문자열 속 키워드는 무시한다', () => {
    const s = base("SELECT 'FROM customers' AS x -- LEFT JOIN customers\nFROM orders /* JOIN x */ o")
    expect(s.base).toEqual({ kind: 'table', table: ORDERS, alias: 'o' })
    expect(s.join).toBeNull()
  })

  it('SELECT가 아닌 문장', () => {
    expect(read('INSERT INTO orders VALUES (1)').state).toBe('dml')
    expect(read('  create table x (a number)')).toMatchObject({ state: 'ddl', kind: 'CREATE_TABLE', name: 'X' })
    expect(read('CREATE OR REPLACE PROCEDURE p IS BEGIN NULL')).toEqual({ state: 'other', keyword: 'CREATE' })
  })
})

describe('readShape: 단계 그림 대신 최종 결과로 보여 주는 부분', () => {
  it('GROUP BY 없이 쓴 HAVING은 조인 결과 전체를 한 그룹으로', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id HAVING COUNT(*) > 1')
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
    expect(s.note).toBeNull()
    expect(s.group).toMatchObject({ keys: [], implicit: true, having: { text: 'COUNT(*) > 1' } })
  })

  it('ORDER BY는 행 집합을 바꾸지 않으므로 안내하지 않는다', () => {
    expect(base('SELECT * FROM orders ORDER BY amount').note).toBeNull()
  })

  it('WITH 문장', () => {
    const s = base('WITH x AS (SELECT 1 FROM dual) SELECT * FROM x')
    expect(s.base).toEqual({ kind: 'derived', sql: 'SELECT * FROM x', alias: null, closed: true, cte: 'x' })
    expect(s.with).toBe('WITH x AS (SELECT 1 FROM dual)')
    expect(s.note).toBeNull()
  })
})

describe('readShape: ON 조건이 맞지 않을 때 이유', () => {
  const issue = (on: string) => base(`SELECT * FROM orders o LEFT JOIN customers c ON ${on}`).join?.issue

  it('쓰는 중(어떤 이름의 앞부분)에는 이유를 말하지 않는다', () => {
    expect(issue('o.customer_id = c.cust')).toBeNull()
    expect(issue('o.customer_id = cu')).toBeNull()
    expect(issue('o.customer_id = c.')).toBeNull()
  })

  it('별칭을 붙인 테이블을 이름으로 부르면', () => {
    expect(issue('orders.customer_id = customers.customer_id')).toBe(
      'orders에는 별칭 o를 붙였으므로 o.CUSTOMER_ID로 써야 합니다',
    )
  })

  it('없는 컬럼', () => {
    expect(issue('o.customer_id = c.custid')).toBe('CUSTOMERS에 custid 컬럼이 없습니다')
  })

  it('없는 별칭', () => {
    expect(issue('x.customer_id = c.customer_id')).toBe('x라는 테이블이나 별칭이 없습니다 (o, c 중에서 쓰세요)')
  })

  it('맞으면 이유가 없다', () => {
    expect(issue('o.customer_id = c.customer_id')).toBeNull()
  })
})

describe('readShape: WHERE', () => {
  const where = (sql: string) => base(sql).where

  it('WHERE가 없으면 null', () => {
    expect(where('SELECT * FROM orders o')).toBeNull()
  })

  it('WHERE만 쓰면 조건 대기', () => {
    expect(where('SELECT * FROM orders o WHERE')).toEqual({ text: '', complete: false, blocked: null, unsupported: null, baseCall: 'o', joinCall: null, subqueries: [] })
  })

  it('조건 원문과 테이블을 부르는 이름', () => {
    expect(where('SELECT * FROM orders o WHERE o.amount > 30000')).toEqual({
      text: 'o.amount > 30000',
      complete: true,
      blocked: null,
      unsupported: null,
      baseCall: 'o',
      joinCall: null,
      subqueries: [],
    })
    const j = where('SELECT * FROM orders LEFT JOIN customers c ON orders.customer_id = c.customer_id WHERE c.city IS NULL')
    expect(j).toMatchObject({ text: 'c.city IS NULL', complete: true, baseCall: 'orders', joinCall: 'c' })
    expect(where('SELECT * FROM "My Table" WHERE "My Table"."Id" = 1')).toMatchObject({ baseCall: '"My Table"', complete: true })
  })

  it('WHERE 뒤 GROUP BY: WHERE는 GROUP BY 앞에서 끝나고 GROUP BY도 읽는다', () => {
    expect(base('SELECT * FROM orders o WHERE o.amount > 1').note).toBeNull()
    const s = base('SELECT customer_id FROM orders o WHERE o.amount > 1 GROUP BY customer_id')
    expect(s.where?.text).toBe('o.amount > 1')
    expect(s.group?.keys).toEqual(['customer_id'])
    expect(s.note).toBeNull()
  })

  it('절 끝: ORDER BY 앞까지, 괄호 안 ORDER BY는 무시, 문장 끝 ; 제외', () => {
    expect(where('SELECT * FROM orders o WHERE o.amount > 1 ORDER BY o.amount')?.text).toBe('o.amount > 1')
    expect(where('SELECT * FROM orders o WHERE o.customer_id IN (SELECT customer_id FROM customers ORDER BY 1);')?.text).toBe(
      'o.customer_id IN (SELECT customer_id FROM customers ORDER BY 1)',
    )
  })

  it('쓰다 만 조건은 완성이 아니다', () => {
    for (const cond of [
      'o.amount >',
      'o.amount > 1 AND',
      'o.amount > 1 OR',
      'o.city IS',
      'o.city IS NOT',
      'o.city LIKE',
      'o.amount BETWEEN 1',
      'o.amount BETWEEN 1 AND',
      'o.',
      "o.city = '서울",
      'o.customer_id IN (1, 2',
      'NOT',
      'UPPER(o.city',
    ]) {
      expect(where(`SELECT * FROM orders o WHERE ${cond}`)?.complete, cond).toBe(false)
    }
  })

  it('완성된 조건', () => {
    for (const cond of [
      'o.amount > 1',
      'o.amount BETWEEN 1 AND 5',
      "o.city = '서울'",
      'o.city IS NOT NULL',
      'o.customer_id IN (1, 2)',
      'UPPER(o.city) LIKE \'S%\'',
      'NOT (o.amount > 1)',
      'EXISTS (SELECT 1 FROM customers c WHERE c.customer_id = o.customer_id)',
    ]) {
      expect(where(`SELECT * FROM orders o WHERE ${cond}`)?.complete, cond).toBe(true)
    }
  })

  it('데이터를 바꿀 수 있는 조건은 막는다(문자열 속 글자는 괜찮다)', () => {
    expect(where('SELECT * FROM orders o WHERE seq.NEXTVAL > 0')?.blocked).toBe('NEXTVAL')
    expect(where('SELECT * FROM orders o WHERE EXISTS (SELECT 1 FROM FINAL TABLE (DELETE FROM x))')?.blocked).toBe('DELETE')
    expect(where('SELECT * FROM orders o WHERE DBMS_LOCK.SLEEP(1) IS NULL')?.blocked).toBe('DBMS_LOCK')
    expect(where("SELECT * FROM orders o WHERE o.city <> 'delete; drop'")?.blocked).toBeNull()
  })
})

describe('readShape: SELECT 컬럼', () => {
  const picked = (sql: string) => base(sql).picked

  it('고른 컬럼이 없거나 *이면 전부', () => {
    expect(picked('SELECT FROM orders')).toBeNull()
    expect(picked('SELECT * FROM orders')).toEqual({ base: 'all', join: 'all' })
  })

  it('이름을 쓰면 그 컬럼만, 대소문자와 별칭을 따른다', () => {
    expect(picked('SELECT order_id, amount FROM orders')).toEqual({ base: ['ORDER_ID', 'AMOUNT'], join: [] })
    expect(picked('SELECT o.amount AS total FROM orders o')).toEqual({ base: ['AMOUNT'], join: [] })
  })

  it('식과 함수 안의 컬럼도 고른 것으로 본다. 함수 이름과 결과 별칭은 컬럼이 아니다', () => {
    expect(picked("SELECT UPPER(o.customer_id) cid, amount * 2 doubled FROM orders o")).toEqual({
      base: ['CUSTOMER_ID', 'AMOUNT'],
      join: [],
    })
    expect(picked("SELECT 'amount' FROM orders")).toEqual({ base: [], join: [] })
  })

  it('COUNT(*)의 *는 모든 컬럼이 아니다', () => {
    expect(picked('SELECT COUNT(*) FROM orders')).toEqual({ base: [], join: [] })
  })

  it('조인이면 별칭으로 어느 쪽 컬럼인지 가리고, 별칭.*는 그쪽 전부', () => {
    expect(picked('SELECT o.order_id, c.name FROM orders o JOIN customers c ON o.customer_id = c.customer_id')).toEqual({
      base: ['ORDER_ID'],
      join: ['NAME'],
    })
    expect(picked('SELECT c.*, o.amount FROM orders o JOIN customers c ON o.customer_id = c.customer_id')).toEqual({
      base: ['AMOUNT'],
      join: 'all',
    })
  })

  it('양쪽에 있는 이름을 그냥 쓰면 양쪽 모두 고른 것으로 본다', () => {
    expect(picked('SELECT customer_id FROM orders o JOIN customers c ON o.customer_id = c.customer_id')).toEqual({
      base: ['CUSTOMER_ID'],
      join: ['CUSTOMER_ID'],
    })
  })

  it('SELECT를 먼저 쓰고 FROM을 나중에 써도 적용된다', () => {
    expect(readShape('SELECT amount FROM orders', 'SELECT amount'.length, tables)).toMatchObject({ picked: { base: ['AMOUNT'] } })
  })

  it('DISTINCT는 건너뛰고 컬럼을 읽는다', () => {
    expect(picked('SELECT DISTINCT customer_id FROM orders')).toEqual({ base: ['CUSTOMER_ID'], join: [] })
  })
})

describe('readShape: ORDER BY', () => {
  const order = (sql: string) => base(sql).order

  it('ORDER BY가 없으면 null, 쓰기 시작하면 입력 대기', () => {
    expect(order('SELECT * FROM orders')).toBeNull()
    expect(order('SELECT * FROM orders ORDER BY')).toMatchObject({ items: [], complete: false })
    expect(order('SELECT * FROM orders ORDER BY amount,')).toMatchObject({ complete: false })
  })

  it('기준·방향·NULL 순서를 항목별로 읽는다', () => {
    expect(order('SELECT * FROM orders o ORDER BY o.amount DESC NULLS LAST, order_id')).toEqual({
      text: 'o.amount DESC NULLS LAST, order_id',
      items: [
        { expr: 'o.amount', dir: 'DESC', nulls: 'LAST' },
        { expr: 'order_id', dir: null, nulls: null },
      ],
      complete: true,
      blocked: null,
      issue: null,
      call: 'o',
      joinCall: null,
    })
  })

  it('괄호와 함수가 든 기준도 하나로 읽는다', () => {
    expect(order('SELECT * FROM orders ORDER BY NVL(amount, 0) asc')?.items).toEqual([{ expr: 'NVL(amount, 0)', dir: 'ASC', nulls: null }])
  })

  it('쓰다 만 기준은 완성되지 않은 것으로 본다', () => {
    expect(order('SELECT * FROM orders ORDER BY amount NULLS')?.complete).toBe(false)
    expect(order('SELECT * FROM orders ORDER BY amount +')?.complete).toBe(false)
    expect(order('SELECT * FROM orders ORDER BY NVL(amount')?.complete).toBe(false)
    expect(order('SELECT * FROM orders o ORDER BY o.')?.complete).toBe(false)
  })

  it('위치 번호와 SELECT 별칭은 그 식으로 바꾼다', () => {
    expect(order('SELECT order_id, amount * 2 AS doubled FROM orders ORDER BY 2 DESC')?.items).toEqual([
      { expr: 'amount * 2', dir: 'DESC', nulls: null },
    ])
    expect(order('SELECT order_id, amount * 2 AS doubled FROM orders ORDER BY doubled')?.items).toEqual([
      { expr: 'amount * 2', dir: null, nulls: null },
    ])
  })

  it('위치 번호가 *·별칭.*의 컬럼을 가리키면 펼친 컬럼으로 바꾼다', () => {
    expect(order('SELECT * FROM orders ORDER BY 2 DESC')?.items).toEqual([{ expr: 'CUSTOMER_ID', dir: 'DESC', nulls: null }])
    expect(order('SELECT * FROM orders ORDER BY 3')?.issue).toBeNull()
    expect(order('SELECT o.* FROM orders o JOIN customers c ON c.customer_id = o.customer_id ORDER BY 1')?.items).toEqual([
      { expr: 'o.ORDER_ID', dir: null, nulls: null },
    ])
    expect(order('SELECT c.name, o.* FROM orders o JOIN customers c ON c.customer_id = o.customer_id ORDER BY 3, 1')?.items.map((i) => i.expr)).toEqual([
      'o.CUSTOMER_ID',
      'c.name',
    ])
    // USING으로 합친 컬럼은 * 맨 앞에 한 번 나온다
    const u = order('SELECT * FROM orders o JOIN customers c USING (customer_id) ORDER BY 1, 3')
    expect(u?.items.map((i) => i.expr).join(' | ')).not.toContain('*')
    expect(u?.items[1].expr).toBe('o.AMOUNT')
  })

  it('*가 몇 개의 컬럼인지 모르면(컬럼을 모르는 인라인 뷰 등) 위치 번호를 짐작하지 않는다', () => {
    const o = order('SELECT * FROM (SELECT 1 AS a FROM dual) v ORDER BY 1')
    expect(o?.issue).toBeNull()
    expect(o?.unresolved).toBe(true)
    expect(o?.items.map((i) => i.expr).join()).not.toContain('*')
  })

  it('*를 펼쳐도 없는 위치 번호면 이유를 남긴다', () => {
    expect(order('SELECT * FROM orders ORDER BY 4')?.issue).toBe('ORDER BY 4: SELECT에 4번째 항목이 없습니다')
  })

  it('없는 위치 번호는 완성되지 않은 것으로 보고 이유를 남긴다', () => {
    const o = order('SELECT order_id FROM orders ORDER BY 3')
    expect(o?.complete).toBe(false)
    expect(o?.issue).toBe('ORDER BY 3: SELECT에 3번째 항목이 없습니다')
  })

  it('데이터를 바꿀 수 있는 단어는 막는다', () => {
    expect(order('SELECT * FROM orders ORDER BY seq.NEXTVAL')?.blocked).toBe('NEXTVAL')
  })

  it('ORDER BY 뒤 FETCH는 ORDER BY의 끝이다', () => {
    const s = base('SELECT * FROM orders ORDER BY amount FETCH FIRST 3 ROWS ONLY')
    expect(s.order?.items).toEqual([{ expr: 'amount', dir: null, nulls: null }])
    expect(s.order?.complete).toBe(true)
    expect(s.note).toBeNull()
  })

  it('WHERE 뒤 ORDER BY도 읽고 WHERE는 그대로', () => {
    const s = base("SELECT * FROM orders WHERE amount > 10 ORDER BY amount")
    expect(s.where?.text).toBe('amount > 10')
    expect(s.order?.items).toEqual([{ expr: 'amount', dir: null, nulls: null }])
  })

  it('괄호 속 ORDER BY(분석 함수)는 문장의 ORDER BY가 아니다', () => {
    expect(order('SELECT ROW_NUMBER() OVER (ORDER BY amount) FROM orders')).toBeNull()
  })
})

describe('readShape: GROUP BY', () => {
  const group = (sql: string) => base(sql).group

  it('없으면 null', () => {
    expect(group('SELECT * FROM orders')).toBeNull()
  })

  it('기준과 SELECT의 집계 함수를 읽는다(결과 별칭은 빼고)', () => {
    const s = base('SELECT customer_id, COUNT(*), SUM(o.amount) total FROM orders o GROUP BY customer_id')
    expect(s.group).toEqual({
      keys: ['customer_id'],
      sets: null,
      aggregates: ['COUNT(*)', 'SUM(o.amount)'],
      having: null,
      complete: true,
      blocked: null,
      implicit: false,
      call: 'o',
      joinCall: null,
    })
    expect(s.note).toBeNull()
  })

  it('여러 기준과 식', () => {
    expect(group("SELECT COUNT(*) FROM orders GROUP BY TO_CHAR(order_date, 'YYYY'), customer_id")?.keys).toEqual([
      "TO_CHAR(order_date, 'YYYY')",
      'customer_id',
    ])
  })

  it('쓰는 중이면 완성되지 않은 것으로', () => {
    expect(group('SELECT COUNT(*) FROM orders GROUP BY')?.complete).toBe(false)
    expect(group('SELECT COUNT(*) FROM orders GROUP BY customer_id,')?.complete).toBe(false)
  })

  it('GROUP BY 없이 집계 함수만 있으면 전체가 한 그룹', () => {
    expect(group('SELECT COUNT(*), MAX(amount) FROM orders')).toMatchObject({ keys: [], aggregates: ['COUNT(*)', 'MAX(amount)'], implicit: true, complete: true })
  })

  it('이름 붙인 창(OVER w … WINDOW w AS (…))도 분석 함수다: 집계로 묶지 않고, 값은 최종 결과 표에서', () => {
    const s = base('SELECT id, SUM(id) OVER w AS run FROM sales WINDOW w AS (ORDER BY id)')
    expect(s.group).toBeNull()
    expect(s.output?.unsupported).toBe('WINDOW로 이름 붙인 분석 함수는 DB가 실행한 최종 결과 표에서 값을 보여 줍니다')
    expect(s.result?.complete).toBe(true)
  })

  it('분석 함수(OVER)는 집계가 아니다', () => {
    expect(group('SELECT COUNT(*) OVER () AS n FROM orders')).toBeNull()
  })

  it('HAVING을 읽고, 뒤의 ORDER BY도 그대로', () => {
    const s = base('SELECT customer_id, COUNT(*) FROM orders GROUP BY customer_id HAVING COUNT(*) > 1 ORDER BY 2 DESC')
    expect(s.group?.having).toEqual({ text: 'COUNT(*) > 1', complete: true, blocked: null })
    expect(s.order?.items).toEqual([{ expr: 'COUNT(*)', dir: 'DESC', nulls: null }])
  })

  it('HAVING을 쓰는 중', () => {
    expect(group('SELECT customer_id, COUNT(*) FROM orders GROUP BY customer_id HAVING COUNT(*) >')?.having?.complete).toBe(false)
  })

  it('ROLLUP은 소계 행을 DB가 만들도록 그대로 둔다', () => {
    const s = base('SELECT customer_id, COUNT(*) FROM orders GROUP BY ROLLUP(customer_id)')
    expect(s.group).toMatchObject({ keys: ['customer_id'], sets: { kind: 'ROLLUP', text: 'ROLLUP(customer_id)' } })
    expect(s.note).toBeNull()
  })

  it('데이터를 바꿀 수 있는 단어는 막는다', () => {
    expect(group('SELECT COUNT(*) FROM orders GROUP BY seq.NEXTVAL')?.blocked).toBe('NEXTVAL')
    expect(group('SELECT COUNT(*) FROM orders GROUP BY a HAVING seq.NEXTVAL > 0')?.having?.blocked).toBe('NEXTVAL')
  })

  it('조인에서는 양쪽 별칭을 기억한다', () => {
    expect(
      group('SELECT c.name, COUNT(*) FROM orders o JOIN customers c ON o.customer_id = c.customer_id GROUP BY c.name'),
    ).toMatchObject({ keys: ['c.name'], call: 'o', joinCall: 'c' })
  })
})

describe('readShape: 데이터 변경(INSERT·UPDATE·DELETE)', () => {
  const dml = (sql: string) => {
    const s = read(sql)
    if (s.state !== 'dml') throw new Error(`dml이 아님: ${s.state}`)
    return s
  }

  it('DELETE: 테이블, 별칭, 조건', () => {
    expect(dml('DELETE FROM orders o WHERE o.amount > 100')).toEqual({
      state: 'dml',
      sql: 'DELETE FROM orders o WHERE o.amount > 100',
      kind: 'DELETE',
      table: { kind: 'table', table: ORDERS, alias: 'o' },
      call: 'o',
      where: { text: 'o.amount > 100', complete: true, blocked: null },
      sets: [],
      columns: [],
      values: [],
      select: null,
      complete: true,
      blocked: null,
    })
    expect(dml('DELETE orders')).toMatchObject({ table: { kind: 'table', table: ORDERS, alias: null }, call: 'orders', where: null, complete: true })
  })

  it('DELETE: 조건을 쓰는 중이면 완성되지 않음', () => {
    expect(dml('DELETE FROM orders WHERE amount >').complete).toBe(false)
    expect(dml('DELETE FROM ord').table).toEqual({ kind: 'typing', text: 'ord' })
    expect(dml('DELETE FROM ord').complete).toBe(false)
  })

  it('UPDATE: SET 항목을 컬럼과 식으로 나눈다', () => {
    const s = dml("UPDATE orders o SET amount = o.amount * 2, customer_id = NVL(customer_id, 'C00') WHERE o.order_id = 1")
    expect(s.sets).toEqual([
      { column: 'amount', expr: 'o.amount * 2' },
      { column: 'customer_id', expr: "NVL(customer_id, 'C00')" },
    ])
    expect(s.where?.text).toBe('o.order_id = 1')
    expect(s.call).toBe('o')
    expect(s.complete).toBe(true)
  })

  it('UPDATE: SET을 쓰는 중이면 완성되지 않음', () => {
    expect(dml('UPDATE orders SET').complete).toBe(false)
    expect(dml('UPDATE orders SET amount =').complete).toBe(false)
    expect(dml('UPDATE orders SET amount = 1,').complete).toBe(false)
    expect(dml('UPDATE orders SET amount 1').complete).toBe(false)
  })

  it('INSERT VALUES: 컬럼 목록과 여러 행의 값', () => {
    const s = dml("INSERT INTO orders (order_id, customer_id) VALUES (1, 'C01'), (2, NVL(NULL, 'C,2'))")
    expect(s.columns).toEqual(['order_id', 'customer_id'])
    expect(s.values).toEqual([
      ['1', "'C01'"],
      ['2', "NVL(NULL, 'C,2')"],
    ])
    expect(s.complete).toBe(true)
    expect(dml("INSERT INTO orders VALUES (1, 'C01', 3)").columns).toEqual([])
  })

  it('INSERT: 괄호를 닫지 않았거나 값이 비면 완성되지 않음', () => {
    expect(dml('INSERT INTO orders VALUES (1, ').complete).toBe(false)
    expect(dml('INSERT INTO orders VALUES (1, )').complete).toBe(false)
    expect(dml('INSERT INTO orders VALUES').complete).toBe(false)
    expect(dml('INSERT INTO orders (order_id').complete).toBe(false)
  })

  it('INSERT SELECT', () => {
    const s = dml('INSERT INTO orders (order_id, customer_id) SELECT order_id + 100, customer_id FROM orders WHERE amount > 1')
    expect(s.select).toBe('SELECT order_id + 100, customer_id FROM orders WHERE amount > 1')
    expect(s.complete).toBe(true)
    expect(dml('INSERT INTO orders SELECT * FROM orders WHERE').complete).toBe(false)
  })

  it('식 속의 위험한 단어는 막는다(문장 첫 단어는 상관없다)', () => {
    expect(dml('UPDATE orders SET order_id = seq.NEXTVAL').blocked).toBe('NEXTVAL')
    expect(dml('DELETE FROM orders WHERE order_id IN (SELECT order_id FROM orders)').blocked).toBeNull()
    expect(dml("INSERT INTO orders VALUES (DBMS_RANDOM.VALUE, 'a', 1)").blocked).toBe('DBMS_RANDOM')
  })

  it('MERGE와 INSERT ALL은 각자의 미리보기 모양으로 읽는다', () => {
    expect(read('MERGE INTO orders o USING customers c ON (1 = 1)')).toMatchObject({ state: 'merge', complete: false })
    expect(read('INSERT ALL INTO orders VALUES (1, 2, 3) SELECT * FROM dual')).toMatchObject({ state: 'insertMulti', complete: true })
  })
})

describe('readShape: SELECT 결과 컬럼(계산 컬럼·CASE·함수)', () => {
  const output = (sql: string) => base(sql).output

  it('항목마다 식, 이름, 계산한 컬럼인지', () => {
    expect(output('SELECT ORDER_ID, AMOUNT * 12 AS YEARLY, NVL(AMOUNT, 0) FROM orders')).toEqual({
      items: [
        { expr: 'ORDER_ID', label: 'ORDER_ID', computed: false },
        { expr: 'AMOUNT * 12', label: 'YEARLY', computed: true },
        { expr: 'NVL(AMOUNT, 0)', label: 'NVL(AMOUNT, 0)', computed: true },
      ],
      complete: true,
      blocked: null,
      unsupported: null,
      call: 'orders',
      joinCall: null,
      scalarSubquery: false,
      window: null,
      expanded: true,
    })
  })

  it('CASE … END는 END를 별칭으로 보지 않는다', () => {
    const o = output("SELECT CASE WHEN AMOUNT > 10 THEN 'big' ELSE 'small' END FROM orders")
    expect(o?.items).toEqual([{ expr: "CASE WHEN AMOUNT > 10 THEN 'big' ELSE 'small' END", label: "CASE WHEN AMOUNT > 10 THEN 'big' ELSE 'small' END", computed: true }])
    expect(output("SELECT CASE WHEN AMOUNT > 10 THEN 'big' END grade FROM orders")?.items[0]).toMatchObject({ label: 'grade', computed: true })
  })

  it('별칭을 붙인 컬럼과 테이블.컬럼은 계산 컬럼이 아니다', () => {
    expect(output('SELECT o.ORDER_ID id, o.AMOUNT FROM orders o')?.items).toEqual([
      { expr: 'o.ORDER_ID', label: 'id', computed: false },
      { expr: 'o.AMOUNT', label: 'AMOUNT', computed: false },
    ])
  })

  it('*와 별칭.*는 컬럼으로 펼친다', () => {
    expect(output('SELECT * FROM orders')?.items.map((i) => i.expr)).toEqual(['ORDER_ID', 'CUSTOMER_ID', 'AMOUNT'])
    expect(output('SELECT o.*, AMOUNT + 1 FROM orders o')?.items).toEqual([
      { expr: 'o.ORDER_ID', label: 'ORDER_ID', computed: false },
      { expr: 'o.CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false },
      { expr: 'o.AMOUNT', label: 'AMOUNT', computed: false },
      { expr: 'AMOUNT + 1', label: 'AMOUNT + 1', computed: true },
    ])
    const j = output('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id')
    expect(j?.items.map((i) => i.expr)).toEqual(['o.ORDER_ID', 'o.CUSTOMER_ID', 'o.AMOUNT', 'c.CUSTOMER_ID', 'c.NAME'])
  })

  it('쓰는 중이면 완성되지 않음', () => {
    expect(output('SELECT AMOUNT * FROM orders')?.complete).toBe(false)
    expect(output('SELECT AMOUNT, FROM orders')?.complete).toBe(false)
    expect(output('SELECT AMOUNT - FROM orders')?.complete).toBe(false)
  })

  it('ROWNUM 컬럼은 최종 결과로 보여 준다(분석 함수는 계산한다)', () => {
    expect(output('SELECT ROW_NUMBER() OVER (ORDER BY AMOUNT) FROM orders')?.unsupported).toBeNull()
    expect(output('SELECT ROWNUM, ORDER_ID FROM orders')?.unsupported).toBe('ROWNUM 컬럼은 DB가 실행한 최종 결과 표에서 값을 보여 줍니다')
  })

  it('데이터를 바꿀 수 있는 식은 막는다', () => {
    expect(output('SELECT seq.NEXTVAL FROM orders')?.blocked).toBe('NEXTVAL')
  })
})

describe('readShape: DISTINCT', () => {
  it('DISTINCT를 읽고 안내하지 않는다', () => {
    const s = base('SELECT DISTINCT CUSTOMER_ID FROM orders')
    expect(s.distinct).toBe(true)
    expect(s.output?.items).toEqual([{ expr: 'CUSTOMER_ID', label: 'CUSTOMER_ID', computed: false }])
    expect(s.note).toBeNull()
    expect(base('SELECT UNIQUE CUSTOMER_ID FROM orders').distinct).toBe(true)
    expect(base('SELECT CUSTOMER_ID FROM orders').distinct).toBe(false)
  })

  it('집계 함수 속 DISTINCT는 문장의 DISTINCT가 아니다', () => {
    expect(base('SELECT COUNT(DISTINCT CUSTOMER_ID) FROM orders').distinct).toBe(false)
  })

  it('GROUP BY와 함께 쓰면 그룹 결과에서 중복을 뺀다', () => {
    const s = base('SELECT DISTINCT CUSTOMER_ID FROM orders GROUP BY CUSTOMER_ID')
    expect(s.distinct).toBe(false)
    expect(s.group?.distinctOn).toEqual(['CUSTOMER_ID'])
    expect(s.note).toBeNull()
  })
})

describe('readShape: 행 개수 제한', () => {
  const limit = (sql: string) => base(sql).limit

  it('FETCH FIRST n ROWS ONLY', () => {
    expect(limit('SELECT * FROM orders ORDER BY amount FETCH FIRST 3 ROWS ONLY')).toEqual({ count: 3, offset: 0, syntax: 'FETCH', complete: true, issue: null })
    expect(limit('SELECT * FROM orders FETCH FIRST ROW ONLY')).toMatchObject({ count: 1, complete: true })
    expect(limit('SELECT * FROM orders FETCH NEXT 2 ROWS ONLY')).toMatchObject({ count: 2, complete: true })
  })

  it('OFFSET m ROWS (FETCH …)', () => {
    expect(limit('SELECT * FROM orders ORDER BY amount OFFSET 2 ROWS FETCH NEXT 3 ROWS ONLY')).toEqual({ count: 3, offset: 2, syntax: 'FETCH', complete: true, issue: null })
    expect(limit('SELECT * FROM orders OFFSET 2 ROWS')).toEqual({ count: null, offset: 2, syntax: 'FETCH', complete: true, issue: null })
  })

  it('LIMIT n (OFFSET m)', () => {
    expect(limit('SELECT * FROM orders LIMIT 5')).toEqual({ count: 5, offset: 0, syntax: 'LIMIT', complete: true, issue: null })
    expect(limit('SELECT * FROM orders ORDER BY amount LIMIT 5 OFFSET 2')).toMatchObject({ count: 5, offset: 2, syntax: 'LIMIT', complete: true })
  })

  it('쓰는 중이면 완성되지 않음', () => {
    expect(limit('SELECT * FROM orders FETCH FIRST 3')?.complete).toBe(false)
    expect(limit('SELECT * FROM orders FETCH')?.complete).toBe(false)
    expect(limit('SELECT * FROM orders LIMIT')?.complete).toBe(false)
  })

  it('PERCENT와 WITH TIES도 행 개수 제한으로 읽는다', () => {
    const p = base('SELECT * FROM orders ORDER BY amount FETCH FIRST 10 PERCENT ROWS ONLY')
    expect(p.limit).toEqual({ count: 10, offset: 0, syntax: 'FETCH', complete: true, issue: null, percent: true })
    expect(p.note).toBeNull()
    const t = base('SELECT * FROM orders ORDER BY amount FETCH FIRST 3 ROWS WITH TIES')
    expect(t.limit).toEqual({ count: 3, offset: 0, syntax: 'FETCH', complete: true, issue: null, ties: true })
    expect(base('SELECT * FROM orders ORDER BY amount FETCH FIRST 10 PERCENT').limit?.complete).toBe(false)
    expect(base('SELECT * FROM orders ORDER BY amount FETCH FIRST 3 ROWS WITH').limit?.complete).toBe(false)
  })

  it('PIVOT·UNPIVOT은 무엇을 펼치는지 읽는다', () => {
    const p = base("SELECT * FROM orders PIVOT (SUM(amount) FOR customer_id IN ('C1' AS c1, 'C2' AS c2))")
    expect(p.pivot).toEqual({ kind: 'PIVOT', aggregate: 'SUM(amount)', column: 'customer_id', values: "'C1' AS c1, 'C2' AS c2" })
    const u = base('SELECT * FROM orders UNPIVOT (v FOR k IN (amount, order_id))')
    expect(u.pivot).toEqual({ kind: 'UNPIVOT', aggregate: 'v', column: 'k', values: 'amount, order_id' })
  })

  it('WHERE의 ROWNUM 조건은 행 개수 제한으로 읽고 WHERE에서 뺀다', () => {
    const a = base('SELECT * FROM orders WHERE ROWNUM <= 3')
    expect(a.limit).toEqual({ count: 3, offset: 0, syntax: 'ROWNUM', complete: true, issue: null })
    expect(a.where).toBeNull()
    const b = base('SELECT * FROM orders o WHERE o.amount > 5 AND ROWNUM < 4 ORDER BY o.amount')
    expect(b.limit).toMatchObject({ count: 3, syntax: 'ROWNUM' })
    expect(b.where?.text).toBe('o.amount > 5')
    expect(b.order?.items).toEqual([{ expr: 'o.amount', dir: null, nulls: null }])
    expect(limit('SELECT * FROM orders WHERE 3 >= ROWNUM')).toMatchObject({ count: 3 })
    expect(base('SELECT * FROM orders WHERE amount BETWEEN 1 AND 5 AND ROWNUM <= 2').where?.text).toBe('amount BETWEEN 1 AND 5')
  })

  it('ROWNUM = 1은 한 행, 1이 아닌 값과 같으면 행이 나오지 않는다', () => {
    expect(limit('SELECT * FROM orders WHERE ROWNUM = 1')).toMatchObject({ count: 1, issue: null })
    expect(limit('SELECT * FROM orders WHERE ROWNUM = 2')).toMatchObject({
      count: 0,
      issue: 'ROWNUM은 1부터 차례로 붙으므로 ROWNUM = 2는 행이 하나도 나오지 않습니다',
    })
  })

  it('다른 모양의 ROWNUM 조건은 미리 보여 주지 않는다', () => {
    const s = base('SELECT * FROM orders WHERE ROWNUM > 2')
    expect(s.limit).toBeNull()
    expect(s.where?.unsupported).toBe('이 모양의 ROWNUM 조건은 DB가 실행한 최종 결과 표로 보여 줍니다(ROWNUM <= n, < n, = 1은 자르는 곳까지 그립니다)')
    expect(base('SELECT * FROM orders WHERE amount > 1 OR ROWNUM <= 2').where?.unsupported).toBe(
      '이 모양의 ROWNUM 조건은 DB가 실행한 최종 결과 표로 보여 줍니다(ROWNUM <= n, < n, = 1은 자르는 곳까지 그립니다)',
    )
  })

  it('GROUP BY·DISTINCT와 함께 쓰면 그룹(중복을 뺀 결과)을 자른다', () => {
    const g = base('SELECT CUSTOMER_ID, COUNT(*) FROM orders GROUP BY CUSTOMER_ID FETCH FIRST 2 ROWS ONLY')
    expect(g.limit).toBeNull()
    expect(g.group?.limit).toMatchObject({ count: 2 })
    expect(g.note).toBeNull()
    const d = base('SELECT DISTINCT CUSTOMER_ID FROM orders FETCH FIRST 2 ROWS ONLY')
    expect(d.limit).toMatchObject({ count: 2 })
    expect(d.note).toBeNull()
  })
})

describe('readShape: JOIN 종류', () => {
  it('ON 조건은 쓴 그대로 DB에 보낼 조건이 된다', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id')
    expect(s.join).toMatchObject({ how: 'ON', cond: 'o.customer_id = c.customer_id', cross: false, call: 'c' })
    expect(s.baseCall).toBe('o')
    expect(s.prior).toEqual([])
  })

  it('AND로 이은 조건, = 아닌 조건도 그대로 보낸다(강조할 두 컬럼은 없다)', () => {
    const and = base("SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id AND c.name = 'a'")
    expect(and.join).toMatchObject({ cond: "o.customer_id = c.customer_id AND c.name = 'a'", on: null, issue: null })
    expect(and.note).toBeNull()
    const gt = base('SELECT * FROM orders o JOIN customers c ON o.amount > c.customer_id')
    expect(gt.join).toMatchObject({ cond: 'o.amount > c.customer_id', on: null })
    const between = base('SELECT * FROM orders o JOIN customers c ON o.amount BETWEEN 1 AND')
    expect(between.join?.cond).toBeNull()
  })

  it('컬럼과 값의 비교도 조건이 된다', () => {
    expect(base("SELECT * FROM orders o JOIN customers c ON c.name = 'a'").join).toMatchObject({ cond: "c.name = 'a'", on: null })
  })

  it('조건 속 이름이 맞지 않으면 이유', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id AND c.nam = 1')
    expect(s.join?.cond).toBeNull()
    expect(s.join?.issue).toBeNull()
    const bad = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id AND c.zzz = 1')
    expect(bad.join?.issue).toBe('CUSTOMERS에 zzz 컬럼이 없습니다')
  })

  it('데이터를 바꿀 수 있는 단어는 조건으로 보내지 않는다', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id AND NEXTVAL(1) = 1')
    expect(s.join?.cond).toBeNull()
    expect(s.note).toContain('NEXTVAL')
  })

  it('CROSS JOIN은 조건 없이 모든 조합', () => {
    const s = base('SELECT * FROM orders o CROSS JOIN customers c')
    expect(s.join).toMatchObject({ how: 'CROSS', kind: 'INNER', cross: true, cond: null, table: { table: CUSTOMERS } })
    expect(joinReady(s.join)).toBe(true)
    expect(s.note).toBeNull()
  })

  it('쉼표로 이은 테이블도 모든 조합(WHERE가 걸러 낸다)', () => {
    const s = base('SELECT * FROM orders o, customers c WHERE o.customer_id = c.customer_id')
    expect(s.join).toMatchObject({ how: 'COMMA', cross: true, call: 'c' })
    expect(s.where).toMatchObject({ text: 'o.customer_id = c.customer_id', complete: true, joinCall: 'c' })
  })

  it('USING은 같은 뜻의 = 조건으로 바꾸고 합쳐지는 컬럼을 기억한다', () => {
    const s = base('SELECT * FROM orders o JOIN customers c USING (customer_id)')
    expect(s.join).toMatchObject({
      how: 'USING',
      cond: 'o.CUSTOMER_ID = c.CUSTOMER_ID',
      using: [{ name: 'CUSTOMER_ID', expr: 'COALESCE(o.CUSTOMER_ID, c.CUSTOMER_ID)' }],
    })
    expect(base('SELECT * FROM orders o JOIN customers c USING (customer_id').join?.cond).toBeNull()
    expect(base('SELECT * FROM orders o JOIN customers c USING (name)').join?.issue).toBe('name 컬럼이 앞 테이블에 없습니다')
  })

  it('USING으로 합친 컬럼을 한정자 없이 쓰면 DB에 보낼 때 COALESCE로 바꾼다', () => {
    const s = base("SELECT customer_id, o.amount FROM orders o LEFT JOIN customers c USING (customer_id) WHERE customer_id <> 'x' ORDER BY customer_id")
    expect(s.where?.text).toBe("COALESCE(o.CUSTOMER_ID, c.CUSTOMER_ID) <> 'x'")
    expect(s.order?.items[0].expr).toBe('COALESCE(o.CUSTOMER_ID, c.CUSTOMER_ID)')
    expect(s.output?.items[0]).toEqual({ expr: 'COALESCE(o.CUSTOMER_ID, c.CUSTOMER_ID)', label: 'customer_id', computed: false })
    expect(s.output?.items[1].expr).toBe('o.amount')
  })

  it('USING이 있으면 *에서 합친 컬럼은 맨 앞에 한 번만', () => {
    const s = base('SELECT * FROM orders o JOIN customers c USING (customer_id)')
    expect(s.output?.items.map((i) => i.label)).toEqual(['CUSTOMER_ID', 'ORDER_ID', 'AMOUNT', 'NAME'])
  })

  it('NATURAL JOIN은 이름이 같은 컬럼끼리', () => {
    const s = base('SELECT * FROM orders NATURAL LEFT JOIN customers')
    expect(s.join).toMatchObject({ how: 'NATURAL', kind: 'LEFT', cond: 'orders.CUSTOMER_ID = customers.CUSTOMER_ID', cross: false })
    const none = base('SELECT * FROM orders NATURAL JOIN "My Table"')
    expect(none.join).toMatchObject({ how: 'NATURAL', cross: true, cond: null })
  })

  it('같은 테이블을 별칭 둘로(셀프 조인)', () => {
    const s = base('SELECT * FROM orders a JOIN orders b ON a.customer_id = b.customer_id AND a.order_id < b.order_id')
    expect(s.base).toMatchObject({ table: ORDERS, alias: 'a' })
    expect(s.join).toMatchObject({ table: { table: ORDERS, alias: 'b' }, cond: 'a.customer_id = b.customer_id AND a.order_id < b.order_id' })
    const simple = base('SELECT * FROM orders a JOIN orders b ON a.customer_id = b.order_id')
    expect(simple.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'ORDER_ID' })
  })

  it('셋 이상: 앞의 조인은 prior, 마지막 조인은 join', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id LEFT JOIN sales s ON s.id = o.order_id')
    expect(s.prior).toHaveLength(1)
    expect(s.prior[0]).toMatchObject({ table: { table: CUSTOMERS }, call: 'c', cond: 'o.customer_id = c.customer_id' })
    expect(s.join).toMatchObject({ kind: 'LEFT', table: { table: SALES }, call: 's', cond: 's.id = o.order_id', on: { left: 'ORDER_ID', right: 'id' } })
    expect(s.note).toBeNull()
  })

  it('셋째 테이블의 조건은 앞의 모든 테이블 이름을 쓸 수 있다', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id JOIN sales s ON s.customer_id = x.id')
    expect(s.join?.issue).toBe('x라는 테이블이나 별칭이 없습니다 (o, c, s 중에서 쓰세요)')
  })

  it('셋째 테이블을 쓰는 중', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id JOIN sa')
    expect(s.prior[0].cond).toBe('o.customer_id = c.customer_id')
    expect(s.join?.table).toEqual({ kind: 'typing', text: 'sa' })
  })

  it('SELECT에서 가운데 테이블의 컬럼도 고른 것으로 센다', () => {
    const s = base('SELECT c.name, s.id FROM orders o JOIN customers c ON o.customer_id = c.customer_id JOIN sales s ON s.id = o.order_id')
    expect(s.picked).toEqual({ base: [], prior: [['NAME']], join: ['id'] })
  })

  it('(+) 바깥 조인 표기는 LEFT JOIN … ON과 같은 짝 조건으로 읽는다', () => {
    const s = base('SELECT * FROM orders o, customers c WHERE o.customer_id = c.customer_id(+)')
    expect(s.join).toMatchObject({ kind: 'LEFT', how: 'PLUS', cross: false, cond: 'o.customer_id = c.customer_id', on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' }, issue: null })
    expect(s.where).toBeNull()
  })

  it('(+)가 붙은 다른 조건은 짝 조건으로, 나머지는 WHERE에 남는다', () => {
    const s = base("SELECT * FROM orders o, customers c WHERE c.customer_id(+) = o.customer_id AND c.name(+) = '김' AND o.amount > 100")
    expect(s.join).toMatchObject({ kind: 'LEFT', how: 'PLUS', cond: "c.customer_id = o.customer_id AND c.name = '김'" })
    expect(s.where).toMatchObject({ text: 'o.amount > 100', unsupported: null })
  })

  it('앞 테이블 쪽에 (+)를 붙이면 RIGHT 조인', () => {
    const s = base('SELECT * FROM orders o, customers c WHERE o.customer_id(+) = c.customer_id')
    expect(s.join).toMatchObject({ kind: 'RIGHT', how: 'PLUS', cond: 'o.customer_id = c.customer_id' })
  })

  it('양쪽에 (+)를 붙이거나 셋 이상을 엮으면 최종 결과로 보여 준다', () => {
    const s = base('SELECT * FROM orders o, customers c WHERE o.customer_id(+) = c.customer_id(+)')
    expect(s.where?.unsupported).toContain('(+)')
  })
})

describe('readShape: 인라인 뷰(FROM 속 서브쿼리)', () => {
  const sub = 'SELECT customer_id, COUNT(*) AS n FROM orders GROUP BY customer_id'

  it('컬럼을 모르면 derived 자리로 둔다', () => {
    const s = base(`SELECT * FROM (${sub}) v WHERE v.n > 1`)
    expect(s.base).toEqual({ kind: 'derived', sql: sub, alias: 'v', closed: true })
    expect(s.baseCall).toBe('v')
    expect(s.where).toMatchObject({ text: 'v.n > 1', complete: true })
    expect(s.note).toBeNull()
  })

  it('괄호를 닫기 전', () => {
    expect(base('SELECT * FROM (SELECT * FROM orders').base).toMatchObject({ kind: 'derived', closed: false })
  })

  it('DB가 알려 준 컬럼이 있으면 테이블처럼 쓴다', () => {
    const cols = [{ name: 'CUSTOMER_ID', type: '' }, { name: 'N', type: '' }]
    const sql = `SELECT * FROM (${sub}) v JOIN customers c ON c.customer_id = v.customer_id`
    const s = readShape(sql, sql.length, tables, new Map([[sub, cols]]))
    if (s.state !== 'select') throw new Error('select가 아님')
    expect(s.base).toEqual({ kind: 'table', table: { name: 'v', columns: cols }, alias: 'v', subquery: sub })
    expect(s.join).toMatchObject({ cond: 'c.customer_id = v.customer_id', on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' } })
  })

  it('조인할 쪽이 인라인 뷰여도', () => {
    const s = base(`SELECT * FROM customers c JOIN (${sub}) v ON v.customer_id = c.customer_id`)
    expect(s.join?.table).toEqual({ kind: 'derived', sql: sub, alias: 'v', closed: true })
    expect(s.join?.call).toBe('v')
  })

  it('SELECT 아닌 괄호는 안내만', () => {
    expect(base('SELECT * FROM (orders) o').note).toBe('FROM 괄호: DB가 문장 전체를 실행한 최종 결과 표로 바로 보여 줍니다')
  })

  it('DUAL은 없는 테이블이 아니라 최종 결과만 보는 자리', () => {
    for (const sql of ['SELECT 1 AS one FROM dual', 'SELECT 1 FROM DUAL d', 'SELECT LEVEL FROM dual CONNECT BY LEVEL <= 3']) {
      const s = base(sql)
      expect(s.base).toEqual({ kind: 'none' })
      expect(s.note).toMatch(/^(DUAL|CONNECT BY): DB가 문장 전체를 실행한 최종 결과 표로/)
      expect(s.result?.complete).toBe(true)
    }
    // 같은 이름의 테이블을 만들었으면 그 테이블
    expect(readShape('SELECT * FROM dual', 18, [...tables, { name: 'DUAL', columns: [{ name: 'X', type: 'NUMBER' }] }]))
      .toMatchObject({ base: { kind: 'table' } })
  })

  it('LATERAL (…)·FROM 속 함수(range(…) 등)는 없는 테이블이 아니라 최종 결과만 보는 자리', () => {
    const l = base('SELECT o.order_id, t.n FROM orders o, LATERAL (SELECT COUNT(*) AS n FROM customers c WHERE c.customer_id = o.customer_id) t')
    expect(l.join?.table).toEqual({ kind: 'none' })
    expect(l.note).toBe('LATERAL: DB가 문장 전체를 실행한 최종 결과 표로 바로 보여 줍니다')
    const f = base('SELECT i FROM range(1, 5) t(i)')
    expect(f.base).toEqual({ kind: 'none' })
    expect(f.note).toBe('range(…): DB가 문장 전체를 실행한 최종 결과 표로 바로 보여 줍니다')
    expect(base('SELECT * FROM orders o CROSS JOIN UNNEST(ARRAY[1, 2]) AS u(x)').join?.table).toEqual({ kind: 'none' })
  })
})

describe('readShape: WHERE 속 서브쿼리', () => {
  const subs = (sql: string) => base(sql).where?.subqueries

  it('IN·NOT IN·EXISTS·비교 자리를 안다', () => {
    expect(subs('SELECT * FROM orders o WHERE o.customer_id IN (SELECT customer_id FROM customers WHERE name = \'a\')')).toEqual([
      { sql: "SELECT customer_id FROM customers WHERE name = 'a'", role: 'IN', correlated: false },
    ])
    expect(subs('SELECT * FROM orders o WHERE o.customer_id NOT IN (SELECT customer_id FROM customers)')?.[0].role).toBe('NOT IN')
    expect(subs('SELECT * FROM orders o WHERE o.amount > (SELECT AVG(amount) FROM orders)')?.[0]).toMatchObject({ role: 'SCALAR', correlated: false })
    expect(subs('SELECT * FROM orders o WHERE o.amount > ALL (SELECT amount FROM orders)')?.[0].role).toBe('ALL')
  })

  it('바깥 테이블을 부르면 상관 서브쿼리', () => {
    const s = subs('SELECT * FROM customers c WHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id)')
    expect(s).toEqual([{ sql: 'SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id', role: 'EXISTS', correlated: true }])
    const notEx = subs('SELECT * FROM customers c WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.customer_id)')
    expect(notEx?.[0].role).toBe('NOT EXISTS')
  })

  it('안쪽에서 같은 이름을 다시 정의하면 상관이 아니다', () => {
    const s = subs('SELECT * FROM orders o WHERE o.customer_id IN (SELECT o.customer_id FROM orders o WHERE o.amount > 1)')
    expect(s?.[0].correlated).toBe(false)
  })

  it('괄호를 닫기 전에는 없다', () => {
    expect(subs('SELECT * FROM orders o WHERE o.customer_id IN (SELECT customer_id FROM customers')).toEqual([])
  })

  it('조건은 그대로 DB에 보낸다', () => {
    expect(base('SELECT * FROM orders o WHERE o.customer_id IN (SELECT customer_id FROM customers)').where).toMatchObject({
      text: 'o.customer_id IN (SELECT customer_id FROM customers)',
      complete: true,
      unsupported: null,
    })
  })
})

describe('readShape: SELECT 속 서브쿼리', () => {
  it('스칼라 서브쿼리 안의 COUNT는 바깥을 집계로 만들지 않는다', () => {
    const s = base('SELECT c.name, (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.customer_id) AS cnt FROM customers c')
    expect(s.group).toBeNull()
    expect(s.output).toMatchObject({ scalarSubquery: true })
    expect(s.output?.items[1]).toMatchObject({ label: 'cnt', computed: true })
    expect(s.picked).toEqual({ base: ['NAME'], join: [] })
  })
})


describe('readShape: WITH', () => {
  const W = 'WITH big AS (SELECT * FROM orders WHERE amount > 100)'

  it('WITH로 정의한 이름은 인라인 뷰처럼(SELECT * FROM 그 이름)', () => {
    const s = base(`${W} SELECT * FROM big b WHERE b.amount > 200`)
    expect(s.with).toBe(W)
    expect(s.base).toEqual({ kind: 'derived', sql: 'SELECT * FROM big', alias: 'b', closed: true, cte: 'big' })
    expect(s.baseCall).toBe('b')
    expect(s.where?.text).toBe('b.amount > 200')
    expect(s.note).toBeNull()
  })

  it('DB가 알려 준 컬럼이 있으면 테이블처럼, 실제 테이블과 조인도', () => {
    const sql = `${W} SELECT * FROM big JOIN customers c ON c.customer_id = big.customer_id`
    const cols = [{ name: 'ORDER_ID', type: '' }, { name: 'CUSTOMER_ID', type: '' }]
    const s = readShape(sql, sql.length, tables, new Map([[subqueryKey(W, 'SELECT * FROM big'), cols]]))
    if (s.state !== 'select') throw new Error('select가 아님')
    expect(s.base).toEqual({ kind: 'table', table: { name: 'big', columns: cols }, alias: null, subquery: 'SELECT * FROM big', cte: 'big' })
    expect(s.join).toMatchObject({ cond: 'c.customer_id = big.customer_id', on: { left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' } })
  })

  it('여러 개, 컬럼 목록, RECURSIVE도 읽는다', () => {
    const s = base('WITH RECURSIVE a (x) AS (SELECT 1 FROM dual), b AS (SELECT * FROM a) SELECT * FROM b')
    expect(s.with).toBe('WITH RECURSIVE a (x) AS (SELECT 1 FROM dual), b AS (SELECT * FROM a)')
    expect(s.base).toMatchObject({ kind: 'derived', cte: 'b' })
  })

  it('쓰는 중이면 안내만', () => {
    expect(base('WITH big AS (SELECT * FROM orders').note).toBe('WITH 이름 AS (SELECT …) 다음에 SELECT를 쓰면 여기에 나타납니다')
    expect(base('WITH big AS (SELECT * FROM orders)').note).toBe('WITH 이름 AS (SELECT …) 다음에 SELECT를 쓰면 여기에 나타납니다')
  })

  it('데이터를 바꿀 수 있는 단어가 있으면 미리 실행하지 않는다', () => {
    expect(base('WITH x AS (SELECT NEXTVAL FROM dual) SELECT * FROM x').note).toContain('NEXTVAL')
  })
})

describe('readShape: 집합 연산', () => {
  const setop = (sql: string) => {
    const s = read(sql)
    if (s.state !== 'setop') throw new Error(`setop이 아님: ${s.state}`)
    return s
  }

  it('FROM 없이 값만 고른 가지(UNION ALL SELECT 99)도 완성된 가지다', () => {
    const s = setop('SELECT customer_id FROM orders UNION ALL SELECT 99')
    expect(s.branches.map((b) => b.complete)).toEqual([true, true])
    expect(s.complete).toBe(true)
    expect(setop('SELECT customer_id FROM orders UNION ALL SELECT name').branches[1].complete).toBe(false)
  })

  it('가지와 연산을 나눈다. 마지막 ORDER BY는 전체에 걸린다', () => {
    const s = setop('SELECT customer_id FROM orders UNION ALL SELECT customer_id FROM customers ORDER BY 1')
    expect(s.branches).toEqual([
      { sql: 'SELECT customer_id FROM orders', complete: true },
      { sql: 'SELECT customer_id FROM customers', complete: true },
    ])
    expect(s.ops).toEqual(['UNION ALL'])
    expect(s.whole).toBe('SELECT customer_id FROM orders UNION ALL SELECT customer_id FROM customers ORDER BY 1')
    expect(s.complete).toBe(true)
  })

  it('INTERSECT·MINUS·EXCEPT, 세 가지 이상', () => {
    const s = setop('SELECT a FROM x INTERSECT SELECT a FROM y MINUS SELECT a FROM z')
    expect(s.ops).toEqual(['INTERSECT', 'MINUS'])
    expect(s.branches).toHaveLength(3)
    expect(setop('SELECT a FROM x EXCEPT SELECT a FROM y').ops).toEqual(['EXCEPT'])
  })

  it('둘째 가지를 쓰는 중', () => {
    const s = setop('SELECT a FROM x UNION SELECT a FROM')
    expect(s.complete).toBe(false)
    expect(s.branches[1].complete).toBe(false)
  })

  it('괄호 속 UNION은 바깥을 나누지 않는다', () => {
    expect(read('SELECT * FROM (SELECT a FROM x UNION SELECT a FROM y) v').state).toBe('select')
  })

  it('WITH 뒤의 집합 연산', () => {
    const s = setop('WITH t AS (SELECT 1 a FROM dual) SELECT a FROM t UNION SELECT 2 FROM dual')
    expect(s.with).toBe('WITH t AS (SELECT 1 a FROM dual)')
    expect(s.branches[0].sql).toBe('SELECT a FROM t')
  })
})

describe('readShape: 분석 함수(OVER)', () => {
  it('함수, PARTITION BY, ORDER BY를 읽는다', () => {
    const s = base('SELECT o.order_id, ROW_NUMBER() OVER (PARTITION BY o.customer_id ORDER BY o.amount DESC NULLS LAST) AS rn FROM orders o')
    expect(s.output?.window).toEqual({
      label: 'rn',
      func: 'ROW_NUMBER',
      partition: ['o.customer_id'],
      order: [{ expr: 'o.amount', dir: 'DESC', nulls: 'LAST' }],
      frame: false,
      complete: true,
    })
    expect(s.output?.unsupported).toBeNull()
    expect(s.group).toBeNull()
  })

  it('집계 함수에 OVER를 붙이면 GROUP BY가 아니다', () => {
    const s = base('SELECT customer_id, SUM(amount) OVER (PARTITION BY customer_id) AS total FROM orders')
    expect(s.group).toBeNull()
    expect(s.output?.window).toMatchObject({ func: 'SUM', partition: ['customer_id'], order: [] })
  })

  it('ROWS 창 범위와 빈 OVER()', () => {
    const s = base('SELECT SUM(amount) OVER (ORDER BY order_id ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) FROM orders')
    expect(s.output?.window).toMatchObject({ func: 'SUM', order: [{ expr: 'order_id', dir: null, nulls: null }], frame: true })
    expect(base('SELECT COUNT(*) OVER () AS n FROM orders').output?.window).toMatchObject({ func: 'COUNT', partition: [], order: [], label: 'n' })
  })

  it('괄호를 닫기 전에는 다 쓰지 않은 것', () => {
    expect(base('SELECT RANK() OVER (ORDER BY ) FROM orders').output?.window?.complete).toBe(false)
  })
})

describe('readShape: ROLLUP·CUBE·GROUPING SETS', () => {
  it('ROLLUP 속의 식이 기준이 되고 쓴 그대로를 기억한다', () => {
    const s = base('SELECT c.name, o.amount, SUM(o.amount) FROM orders o JOIN customers c ON o.customer_id = c.customer_id GROUP BY ROLLUP(c.name, o.amount)')
    expect(s.group).toMatchObject({ keys: ['c.name', 'o.amount'], sets: { kind: 'ROLLUP', text: 'ROLLUP(c.name, o.amount)', groups: [[0, 1], [0], []] }, complete: true })
    expect(s.note).toBeNull()
  })

  it('CUBE, GROUPING SETS, 일반 기준과 섞어 써도', () => {
    expect(base('SELECT 1 FROM orders GROUP BY CUBE(customer_id, amount)').group).toMatchObject({ keys: ['customer_id', 'amount'], sets: { kind: 'CUBE', groups: [[0, 1], [0], [1], []] } })
    const g = base('SELECT 1 FROM orders GROUP BY order_id, GROUPING SETS((customer_id, amount), (customer_id), ())').group
    expect(g).toMatchObject({ keys: ['order_id', 'customer_id', 'amount'], sets: { kind: 'GROUPING SETS', groups: [[0, 1, 2], [0, 1], [0]] } })
  })

  it('보통 GROUP BY는 sets가 없다', () => {
    expect(base('SELECT customer_id FROM orders GROUP BY customer_id').group?.sets).toBeNull()
  })
})

describe('readShape: 최종 결과(문장 전체)', () => {
  it('다 쓴 SELECT는 무엇이든 최종 결과로 실행할 수 있다', () => {
    for (const sql of [
      'SELECT * FROM orders',
      'SELECT LEVEL, o.order_id FROM orders o START WITH o.order_id = 1 CONNECT BY PRIOR o.order_id = o.customer_id',
      "SELECT * FROM (SELECT customer_id, amount FROM orders) PIVOT (SUM(amount) FOR customer_id IN ('C1' AS c1))",
      'SELECT o.order_id FROM orders o, customers c WHERE o.customer_id = c.customer_id(+)',
    ]) {
      const s = read(sql)
      if (s.state !== 'select') throw new Error(sql)
      expect(s.result, sql).toMatchObject({ sql, complete: true, blocked: null })
    }
  })

  it('첫 테이블 이름의 자리(데이터를 나눠 계산할 때 그 자리만 구간으로 바꾼다)', () => {
    const at = (sql: string, name: string) => ({ start: sql.indexOf(name), end: sql.indexOf(name) + name.length })
    const plain = 'SELECT * FROM orders WHERE amount > 0'
    expect(base(plain).result?.head).toEqual({ ...at(plain, 'orders'), alias: false })
    const aliased = 'SELECT o.order_id FROM orders o, customers c WHERE o.customer_id = c.customer_id(+)'
    expect(base(aliased).result?.head).toEqual({ ...at(aliased, 'orders'), alias: true })
    const as = 'SELECT * FROM orders AS o JOIN customers c ON o.customer_id = c.customer_id'
    expect(base(as).result?.head).toEqual({ ...at(as, 'orders'), alias: true })
    const quoted = 'SELECT * FROM "ORDERS" ORDER BY 1'
    expect(base(quoted).result?.head).toEqual({ ...at(quoted, '"ORDERS"'), alias: false })
    // 인라인 뷰나 주석이 있어 자리가 어긋날 수 있으면 나누지 않는다
    expect(base("SELECT * FROM (SELECT customer_id FROM orders) v").result?.head).toBeUndefined()
    expect(base('SELECT * /* 메모 */ FROM orders').result?.head).toBeUndefined()
    expect(base('SELECT * FROM sch.orders').result?.head).toBeUndefined()
  })

  it('쓰는 중이면 실행하지 않는다', () => {
    for (const sql of ['SELECT * FROM orders WHERE', 'SELECT * FROM orders o JOIN', 'SELECT * FROM orders ORDER BY', 'SELECT * FROM orders WHERE amount >', 'SELECT * FROM orders GROUP BY']) {
      const s = read(sql)
      expect(s.state === 'select' ? s.result?.complete : false, sql).toBe(false)
    }
  })

  it('WITH 뒤의 본문만, 데이터를 바꿀 수 있는 단어는 막는다', () => {
    const s = base('WITH t AS (SELECT 1 a FROM dual) SELECT a FROM t')
    expect(s.result).toMatchObject({ sql: 'SELECT a FROM t', complete: true, blocked: null })
    expect(base('SELECT seq.NEXTVAL FROM dual').result?.blocked).toBe('NEXTVAL')
  })

  it('집합 연산도 문장 전체가 최종 결과', () => {
    const s = read('SELECT a FROM x UNION SELECT a FROM y')
    expect(s.state === 'setop' && s.result).toEqual({ sql: 'SELECT a FROM x UNION SELECT a FROM y', complete: true, blocked: null })
  })
})

describe('readShape: 계층 쿼리(START WITH·CONNECT BY)', () => {
  it('START WITH·CONNECT BY를 읽고 LEVEL을 붙인 쿼리를 만든다', () => {
    const s = base('SELECT o.order_id, o.customer_id FROM orders o START WITH o.order_id = 1 CONNECT BY PRIOR o.order_id = o.customer_id')
    expect(s.hierarchy).toEqual({
      start: 'o.order_id = 1',
      connect: 'PRIOR o.order_id = o.customer_id',
      nocycle: false,
      complete: true,
      blocked: null,
      sql: 'SELECT LEVEL AS "SQLP_LEVEL", o.order_id, o.customer_id FROM orders o START WITH o.order_id = 1 CONNECT BY PRIOR o.order_id = o.customer_id',
    })
    expect(s.note).toBeNull()
    expect(s.where).toBeNull()
  })

  it('CONNECT BY가 먼저 와도, NOCYCLE·WHERE·DISTINCT·*도 읽는다', () => {
    const s = base('SELECT * FROM orders WHERE amount > 1 CONNECT BY NOCYCLE PRIOR order_id = customer_id START WITH customer_id IS NULL')
    expect(s.hierarchy).toMatchObject({ start: 'customer_id IS NULL', connect: 'PRIOR order_id = customer_id', nocycle: true, complete: true })
    expect(s.hierarchy?.sql).toBe('SELECT LEVEL AS "SQLP_LEVEL", orders.* FROM orders WHERE amount > 1 CONNECT BY NOCYCLE PRIOR order_id = customer_id START WITH customer_id IS NULL')
    expect(s.where).toMatchObject({ text: 'amount > 1' })
    const d = base('SELECT DISTINCT LEVEL FROM dual CONNECT BY LEVEL <= 3')
    expect(d.hierarchy?.sql).toBe('SELECT DISTINCT LEVEL AS "SQLP_LEVEL", LEVEL FROM dual CONNECT BY LEVEL <= 3')
  })

  it('쓰는 중이면 기다린다', () => {
    expect(base('SELECT * FROM orders CONNECT BY PRIOR order_id =').hierarchy?.complete).toBe(false)
    expect(base('SELECT * FROM orders START WITH order_id = 1').hierarchy?.complete).toBe(false)
  })
})

describe('readShape: 구조를 바꾸는 문장(DDL)·트랜잭션', () => {
  const ddl = (sql: string) => {
    const s = read(sql)
    if (s.state !== 'ddl') throw new Error(`${sql} → ${s.state}`)
    return s
  }

  it('CREATE TABLE: 컬럼 정의, AS SELECT, 쓰는 중', () => {
    expect(ddl('CREATE TABLE t_new (id NUMBER PRIMARY KEY, name VARCHAR2(20) DEFAULT \'x\' NOT NULL, CONSTRAINT pk UNIQUE (name))')).toMatchObject({
      kind: 'CREATE_TABLE', name: 'T_NEW', columns: [{ name: 'ID', type: 'NUMBER' }, { name: 'NAME', type: 'VARCHAR2(20)' }], asSelect: null, complete: true,
    })
    expect(ddl('CREATE TABLE big AS SELECT * FROM orders WHERE amount > 1')).toMatchObject({ kind: 'CREATE_TABLE', name: 'BIG', asSelect: 'SELECT * FROM orders WHERE amount > 1', complete: true })
    expect(ddl('CREATE TABLE t_new (id NUMBER')).toMatchObject({ kind: 'CREATE_TABLE', complete: false })
    expect(ddl('CREATE TABLE orders (id NUMBER)').issue).toBe('ORDERS라는 테이블이 이미 있어 DB가 오류를 냅니다')
  })

  it('CREATE VIEW·INDEX·SEQUENCE', () => {
    expect(ddl('CREATE OR REPLACE VIEW v_big AS SELECT order_id FROM orders')).toMatchObject({ kind: 'CREATE_VIEW', name: 'V_BIG', asSelect: 'SELECT order_id FROM orders', complete: true })
    expect(ddl('CREATE UNIQUE INDEX ix ON orders (customer_id, amount)')).toMatchObject({ kind: 'INDEX', name: 'IX', unique: true, target: ['CUSTOMER_ID', 'AMOUNT'], complete: true })
    expect(ddl('CREATE INDEX ix ON orders (customer_id)').table).toMatchObject({ kind: 'table', table: { name: 'ORDERS' } })
    expect(ddl('CREATE SEQUENCE seq_o START WITH 100 INCREMENT BY 10')).toMatchObject({ kind: 'SEQUENCE', name: 'SEQ_O', sequence: { start: 100, step: 10 }, complete: true })
    expect(ddl('CREATE SEQUENCE seq_o').sequence).toEqual({ start: 1, step: 1 })
  })

  it('DROP·TRUNCATE·RENAME', () => {
    expect(ddl('DROP TABLE orders PURGE')).toMatchObject({ kind: 'DROP', table: { kind: 'table' }, complete: true })
    expect(ddl('TRUNCATE TABLE orders')).toMatchObject({ kind: 'TRUNCATE', complete: true })
    expect(ddl('DROP TABLE nope').table).toEqual({ kind: 'unknown', text: 'nope' })
    expect(ddl('RENAME orders TO orders_old')).toMatchObject({ kind: 'RENAME', name: 'ORDERS_OLD', complete: true })
    expect(ddl('ALTER TABLE orders RENAME TO o2')).toMatchObject({ kind: 'RENAME', name: 'O2' })
    expect(ddl('ALTER TABLE orders RENAME COLUMN amount TO price')).toMatchObject({ kind: 'RENAME_COLUMN', target: ['AMOUNT', 'PRICE'] })
  })

  it('ALTER TABLE: 컬럼 추가·삭제·NOT NULL·제약', () => {
    expect(ddl("ALTER TABLE orders ADD (memo VARCHAR2(20) DEFAULT 'none' NOT NULL)")).toMatchObject({
      kind: 'ADD_COLUMN', columns: [{ name: 'MEMO', type: 'VARCHAR2(20)' }], defaultValue: "'none'", notNull: true, complete: true,
    })
    expect(ddl('ALTER TABLE orders ADD memo VARCHAR2(20)')).toMatchObject({ kind: 'ADD_COLUMN', defaultValue: null, notNull: false })
    expect(ddl('ALTER TABLE orders DROP COLUMN amount')).toMatchObject({ kind: 'DROP_COLUMN', target: ['AMOUNT'] })
    expect(ddl('ALTER TABLE orders DROP (amount, customer_id)').target).toEqual(['AMOUNT', 'CUSTOMER_ID'])
    expect(ddl('ALTER TABLE orders MODIFY (customer_id NOT NULL)').constraint).toEqual({ kind: 'NOT_NULL', columns: ['CUSTOMER_ID'], check: null, refTable: null, refColumns: [] })
    expect(ddl('ALTER TABLE orders ADD CONSTRAINT pk_o PRIMARY KEY (order_id)').constraint).toEqual({ kind: 'PRIMARY', columns: ['ORDER_ID'], check: null, refTable: null, refColumns: [] })
    expect(ddl('ALTER TABLE orders ADD CHECK (amount > (0))').constraint).toEqual({ kind: 'CHECK', columns: [], check: 'amount > (0)', refTable: null, refColumns: [] })
    expect(ddl('ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (customer_id) REFERENCES customers (customer_id)').constraint).toEqual({
      kind: 'FOREIGN', columns: ['CUSTOMER_ID'], check: null, refTable: 'CUSTOMERS', refColumns: ['CUSTOMER_ID'],
    })
    expect(ddl('ALTER TABLE orders ADD CHECK (amount >').complete).toBe(false)
    expect(ddl('ALTER TABLE orders DROP COLUMN nope').issue).toBe('ORDERS에 NOPE 컬럼이 없습니다')
  })

  it('COMMIT·ROLLBACK·SAVEPOINT', () => {
    expect(ddl('COMMIT')).toMatchObject({ kind: 'TX', name: 'COMMIT', target: [], complete: true })
    expect(ddl('ROLLBACK TO SAVEPOINT sp1')).toMatchObject({ kind: 'TX', name: 'ROLLBACK', target: ['SP1'] })
    expect(ddl('SAVEPOINT sp1')).toMatchObject({ kind: 'TX', name: 'SAVEPOINT', target: ['SP1'] })
  })
})

describe('readShape: MERGE·INSERT ALL/FIRST', () => {
  it('MERGE: 대상·원본·ON·UPDATE·DELETE·INSERT를 읽는다', () => {
    const s = read(`MERGE INTO customers t USING (SELECT customer_id, name FROM orders) s ON (t.customer_id = s.customer_id)
      WHEN MATCHED THEN UPDATE SET t.name = s.name, name2 = UPPER(s.name) WHERE t.name <> s.name DELETE WHERE t.name IS NULL
      WHEN NOT MATCHED THEN INSERT (customer_id, name) VALUES (s.customer_id, NVL(s.name, 'x')) WHERE s.customer_id IS NOT NULL`)
    expect(s).toMatchObject({
      state: 'merge',
      target: { kind: 'table', table: { name: 'CUSTOMERS' } },
      targetAlias: 't',
      source: null,
      sourceSubquery: 'SELECT customer_id, name FROM orders',
      sourceAlias: 's',
      on: 't.customer_id = s.customer_id',
      sets: [{ column: 'name', expr: 's.name' }, { column: 'name2', expr: 'UPPER(s.name)' }],
      updateWhere: 't.name <> s.name',
      deleteWhere: 't.name IS NULL',
      insertColumns: ['customer_id', 'name'],
      insertValues: ['s.customer_id', "NVL(s.name, 'x')"],
      insertWhere: 's.customer_id IS NOT NULL',
      complete: true,
      blocked: null,
    })
  })

  it('MERGE: 원본 테이블 이름, 한쪽 WHEN만, 쓰는 중', () => {
    const s = read('MERGE INTO customers USING orders ON (customers.customer_id = orders.customer_id) WHEN NOT MATCHED THEN INSERT VALUES (orders.customer_id, NULL)')
    expect(s).toMatchObject({ state: 'merge', source: 'orders', sourceAlias: null, sets: [], insertColumns: [], insertValues: ['orders.customer_id', 'NULL'], complete: true })
    expect(read('MERGE INTO customers t USING orders s ON (t.customer_id = s.customer_id) WHEN MATCHED THEN UPDATE SET')).toMatchObject({ state: 'merge', complete: false })
    expect(read('MERGE INTO customers t USING orders s ON (t.customer_id =')).toMatchObject({ state: 'merge', complete: false })
  })

  it('INSERT ALL(조건 없음)과 INSERT FIRST(WHEN·ELSE)', () => {
    const a = read('INSERT ALL INTO orders (order_id) VALUES (n) INTO customers VALUES (n, m) SELECT 1 n, 2 m FROM dual')
    expect(a).toMatchObject({
      state: 'insertMulti',
      mode: 'ALL',
      select: 'SELECT 1 n, 2 m FROM dual',
      branches: [
        { when: null, table: { kind: 'table', table: { name: 'ORDERS' } }, columns: ['order_id'], values: ['n'] },
        { when: null, table: { kind: 'table', table: { name: 'CUSTOMERS' } }, columns: [], values: ['n', 'm'] },
      ],
      complete: true,
    })
    const f = read("INSERT FIRST WHEN amount > (10) THEN INTO orders WHEN amount > 1 THEN INTO customers VALUES (a, 'x') INTO orders ELSE INTO customers SELECT * FROM orders")
    expect(f).toMatchObject({
      state: 'insertMulti',
      mode: 'FIRST',
      select: 'SELECT * FROM orders',
      branches: [
        { when: 'amount > (10)', columns: [], values: [] },
        { when: 'amount > 1', values: ['a', "'x'"] },
        { when: 'amount > 1', values: [] },
        { when: null, else: true },
      ],
    })
    expect(read('INSERT ALL INTO orders VALUES (1) SELECT * FROM')).toMatchObject({ state: 'insertMulti', complete: false })
  })
})

describe('readShape: GROUP BY와 함께 쓴 DISTINCT·행 개수 제한·분석 함수, GROUP BY 없는 HAVING', () => {
  it('DISTINCT는 그룹 결과에서 SELECT 항목이 같은 그룹을 한 번만 남긴다', () => {
    const s = base('SELECT DISTINCT COUNT(*) FROM orders GROUP BY customer_id')
    expect(s.group?.distinctOn).toEqual(['COUNT(*)'])
    expect(s.distinct).toBe(false)
    expect(s.note).toBeNull()
  })

  it('행 개수 제한은 정렬한 그룹을 자른다', () => {
    const s = base('SELECT customer_id, COUNT(*) FROM orders GROUP BY customer_id ORDER BY 2 DESC FETCH FIRST 2 ROWS ONLY')
    expect(s.group?.limit).toMatchObject({ count: 2, offset: 0, syntax: 'FETCH', complete: true })
    expect(s.limit).toBeNull()
    expect(s.note).toBeNull()
    const d = base('SELECT DISTINCT customer_id FROM orders FETCH FIRST 2 ROWS ONLY')
    expect(d.distinct).toBe(true)
    expect(d.limit).toMatchObject({ count: 2 })
    expect(d.note).toBeNull()
  })

  it('분석 함수는 그룹으로 접은 행에서 계산한다', () => {
    const s = base('SELECT customer_id, COUNT(*), RANK() OVER (ORDER BY COUNT(*) DESC) AS r FROM orders GROUP BY customer_id')
    expect(s.group?.windows).toEqual([{ label: 'r', expr: 'RANK() OVER (ORDER BY COUNT(*) DESC)' }])
  })

  it('SELECT에 집계가 없어도 HAVING이 있으면 모든 행이 한 그룹', () => {
    const s = base('SELECT 1 FROM orders HAVING COUNT(*) > 1')
    expect(s.group).toMatchObject({ keys: [], aggregates: [], implicit: true, having: { text: 'COUNT(*) > 1', complete: true } })
    expect(s.note).toBeNull()
  })
})
