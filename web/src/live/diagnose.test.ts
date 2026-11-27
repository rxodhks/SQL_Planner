import { describe, expect, it } from 'vitest'
import type { TableInfo } from '../api'
import { diagnoseRequest, splitAnd } from './diagnose'
import { readShape } from './queryShape'

const readQuery = (sql: string, t: TableInfo[]) => readShape(sql, sql.length, t)

describe('splitAnd', () => {
  it('맨 바깥 AND로만 나눈다(괄호·문자열·BETWEEN 속 AND는 그대로)', () => {
    expect(splitAnd("a = 1 AND (b = 2 AND c = 3) and name = 'x AND y' AND d BETWEEN 1 AND 5 AND e = 2")).toEqual([
      'a = 1',
      '(b = 2 AND c = 3)',
      "name = 'x AND y'",
      'd BETWEEN 1 AND 5',
      'e = 2',
    ])
  })
  it('OR가 맨 바깥에 있으면 나누지 않는다(하나의 조건)', () => {
    expect(splitAnd('a = 1 AND b = 2 OR c = 3')).toEqual(['a = 1 AND b = 2 OR c = 3'])
  })
  it('따옴표 이름·주석 속 AND, 단어 일부(BRAND)는 나누지 않는다', () => {
    expect(splitAnd('"x AND y" = 1 AND brand = 2 -- AND z\n AND w = 1')).toEqual(['"x AND y" = 1', 'brand = 2 -- AND z', 'w = 1'])
  })
})

const tables: TableInfo[] = [
  { name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }, { name: 'CUSTOMER_ID', type: 'VARCHAR2' }, { name: 'STATUS', type: 'VARCHAR2' }] },
  { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR2' }, { name: 'CITY', type: 'VARCHAR2' }] },
]

describe('diagnoseRequest', () => {
  it('첫 테이블, 이은 테이블들, WHERE 조건을 나눠 묻는다', () => {
    const shape = readQuery(
      "WITH t AS (SELECT 1 x FROM dual) SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id WHERE o.status = 'Y' AND c.city = 'Seoul'",
      tables,
    )
    expect(diagnoseRequest(shape)).toEqual({
      with: 'WITH t AS (SELECT 1 x FROM dual)',
      table: 'ORDERS',
      alias: 'o',
      joins: [{ table: 'CUSTOMERS', alias: 'c', kind: 'INNER', on: 'o.customer_id = c.customer_id' }],
      conditions: ["o.status = 'Y'", "c.city = 'Seoul'"],
    })
  })
  it('WHERE가 없으면 조건 없이, 셋 이상 이으면 순서대로', () => {
    const shape = readQuery('SELECT * FROM orders LEFT JOIN customers ON orders.customer_id = customers.customer_id', tables)
    expect(diagnoseRequest(shape)).toMatchObject({ table: 'ORDERS', alias: 'orders', conditions: [], joins: [{ kind: 'LEFT' }] })
  })
  it('계층 쿼리, 오라클 (+) 조인, 데이터를 바꿀 수 있는 단어, 다 쓰지 않은 문장은 묻지 않는다', () => {
    expect(diagnoseRequest(readQuery('SELECT * FROM orders START WITH order_id = 1 CONNECT BY PRIOR order_id = order_id', tables))).toBeNull()
    expect(diagnoseRequest(readQuery('SELECT * FROM orders o, customers c WHERE o.customer_id = c.customer_id(+)', tables))).toBeNull()
    expect(diagnoseRequest(readQuery('SELECT * FROM orders WHERE order_id IN (SELECT seq.NEXTVAL FROM dual)', tables))).toBeNull()
    expect(diagnoseRequest(readQuery('SELECT * FROM orders o JOIN customers c ON', tables))).toBeNull()
    expect(diagnoseRequest(readQuery('INSERT INTO orders VALUES (1)', tables))).toBeNull()
  })
})
