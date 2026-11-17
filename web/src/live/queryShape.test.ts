import { describe, expect, it } from 'vitest'
import type { TableInfo } from '../api'
import { readShape, type QueryShape } from './queryShape'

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
    expect(base('SELECT * FROM dual').base).toEqual({ kind: 'unknown', text: 'dual' })
    expect(base('SELECT * FROM orders o LEFT JOIN cus').join?.table).toEqual({ kind: 'typing', text: 'cus' })
  })

  it('LEFT JOIN만 쓰면 조인할 테이블 자리가 열린다', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN')
    expect(s.base).toEqual({ kind: 'table', table: ORDERS, alias: 'o' })
    expect(s.join).toEqual({ kind: 'LEFT', table: { kind: 'waiting' }, on: null, issue: null })
  })

  it('LEFT만 쓴 상태는 아직 조인이 아니다', () => {
    expect(base('SELECT * FROM orders o LEFT').join).toBeNull()
  })

  it('LEFT JOIN customers → 조인 테이블이 들어오고 ON을 기다린다', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN customers c')
    expect(s.join).toEqual({ kind: 'LEFT', table: { kind: 'table', table: CUSTOMERS, alias: 'c' }, on: null, issue: null })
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
    expect(read('INSERT INTO orders VALUES (1)')).toEqual({ state: 'other', keyword: 'INSERT' })
    expect(read('  create table x (a number)')).toEqual({ state: 'other', keyword: 'CREATE' })
  })
})

describe('readShape: 아직 시각화하지 않는 부분', () => {
  it('FROM 서브쿼리', () => {
    const s = base('SELECT * FROM (SELECT * FROM orders) q')
    expect(s.base).toEqual({ kind: 'none' })
    expect(s.note).toBe('서브쿼리 부분은 아직 시각화하지 않습니다')
  })

  it('쉼표 조인은 기준 테이블까지만', () => {
    const s = base('SELECT * FROM orders o, customers c')
    expect(s.base).toMatchObject({ table: ORDERS })
    expect(s.join).toBeNull()
    expect(s.note).toBe('쉼표로 잇는 조인 부분은 아직 시각화하지 않습니다')
  })

  it('두 번째 JOIN부터는 안내만', () => {
    const s = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id JOIN sales s ON s.id = o.order_id')
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
    expect(s.note).toBe('두 번째 JOIN 부분은 아직 시각화하지 않습니다')
  })

  it('AND나 = 아닌 조건', () => {
    const and = base('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id AND c.name = \'a\'')
    expect(and.join?.on).toBeNull()
    expect(and.note).toBe('여러 조건이나 = 아닌 조건 부분은 아직 시각화하지 않습니다')
    const gt = base('SELECT * FROM orders o JOIN customers c ON o.amount > c.customer_id')
    expect(gt.join?.on).toBeNull()
    expect(gt.note).toBe('여러 조건이나 = 아닌 조건 부분은 아직 시각화하지 않습니다')
  })

  it('USING과 CROSS JOIN', () => {
    const using = base('SELECT * FROM orders JOIN customers USING (customer_id)')
    expect(using.join?.on).toBeNull()
    expect(using.note).toBe('USING 부분은 아직 시각화하지 않습니다')
    const cross = base('SELECT * FROM orders CROSS JOIN customers')
    expect(cross.join).toBeNull()
    expect(cross.note).toBe('CROSS JOIN 부분은 아직 시각화하지 않습니다')
  })

  it('행을 바꾸는 절은 안내하되 조인은 그대로', () => {
    const s = base('SELECT * FROM orders o LEFT JOIN customers c ON o.customer_id = c.customer_id HAVING COUNT(*) > 1')
    expect(s.join?.on).toEqual({ left: 'CUSTOMER_ID', right: 'CUSTOMER_ID' })
    expect(s.note).toBe('HAVING 부분은 아직 시각화하지 않습니다')
    expect(base('SELECT customer_id, COUNT(*) FROM orders GROUP BY customer_id').note).toBe(
      'GROUP BY 부분은 아직 시각화하지 않습니다',
    )
  })

  it('ORDER BY는 행 집합을 바꾸지 않으므로 안내하지 않는다', () => {
    expect(base('SELECT * FROM orders ORDER BY amount').note).toBeNull()
  })

  it('WITH 문장', () => {
    const s = base('WITH x AS (SELECT 1 FROM dual) SELECT * FROM x')
    expect(s.base).toEqual({ kind: 'none' })
    expect(s.note).toBe('WITH 부분은 아직 시각화하지 않습니다')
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
    expect(where('SELECT * FROM orders o WHERE')).toEqual({ text: '', complete: false, blocked: null, baseCall: 'o', joinCall: null })
  })

  it('조건 원문과 테이블을 부르는 이름', () => {
    expect(where('SELECT * FROM orders o WHERE o.amount > 30000')).toEqual({
      text: 'o.amount > 30000',
      complete: true,
      blocked: null,
      baseCall: 'o',
      joinCall: null,
    })
    const j = where('SELECT * FROM orders LEFT JOIN customers c ON orders.customer_id = c.customer_id WHERE c.city IS NULL')
    expect(j).toMatchObject({ text: 'c.city IS NULL', complete: true, baseCall: 'orders', joinCall: 'c' })
    expect(where('SELECT * FROM "My Table" WHERE "My Table"."Id" = 1')).toMatchObject({ baseCall: '"My Table"', complete: true })
  })

  it('WHERE는 더 이상 안내하지 않고, 뒤따르는 GROUP BY는 안내한다', () => {
    expect(base('SELECT * FROM orders o WHERE o.amount > 1').note).toBeNull()
    const s = base('SELECT customer_id FROM orders o WHERE o.amount > 1 GROUP BY customer_id')
    expect(s.where?.text).toBe('o.amount > 1')
    expect(s.note).toBe('GROUP BY 부분은 아직 시각화하지 않습니다')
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
