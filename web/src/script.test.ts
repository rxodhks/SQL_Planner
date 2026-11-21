import { describe, expect, it } from 'vitest'
import { dangerOf, pieceAt, sourceLine, splitScript, toRunnable } from './script'

const texts = (doc: string) => splitScript(doc).map((p) => p.text)

describe('splitScript: SQL 문장', () => {
  it('세미콜론으로 나누고 세미콜론은 뺀다', () => {
    expect(texts('SELECT 1 FROM dual;\nSELECT 2 FROM dual;')).toEqual(['SELECT 1 FROM dual', 'SELECT 2 FROM dual'])
  })

  it('마지막 문장은 세미콜론이 없어도 된다. 빈 문장은 건너뛴다', () => {
    expect(texts(';;\nSELECT 1 FROM dual;\n\n  SELECT 2 FROM dual  ')).toEqual(['SELECT 1 FROM dual', 'SELECT 2 FROM dual'])
  })

  it('문자열·따옴표 이름·주석 속 세미콜론과 /는 나누지 않는다', () => {
    const doc = "SELECT 'a;b' AS \"x;y\" FROM dual -- c;d\n/* e;\n/\n f */ WHERE 1 = 1;\nSELECT q'[it's; ok]' FROM dual;"
    expect(texts(doc)).toEqual([
      "SELECT 'a;b' AS \"x;y\" FROM dual -- c;d\n/* e;\n/\n f */ WHERE 1 = 1",
      "SELECT q'[it's; ok]' FROM dual",
    ])
  })

  it('/만 있는 줄도 문장을 끝낸다', () => {
    expect(texts('SELECT 1 FROM dual\n/\nSELECT 2 FROM dual\n /  \n')).toEqual(['SELECT 1 FROM dual', 'SELECT 2 FROM dual'])
  })

  it('나눗셈의 /는 문장을 끝내지 않는다', () => {
    expect(texts('SELECT 4\n/ 2 FROM dual;')).toEqual(['SELECT 4\n/ 2 FROM dual'])
  })

  it('시작 위치와 줄 번호를 기억한다', () => {
    const doc = 'SELECT 1 FROM dual;\n\n  SELECT 2\n  FROM dual;'
    const [a, b] = splitScript(doc)
    expect([a.from, a.line, a.kind]).toEqual([0, 1, 'sql'])
    expect(doc.slice(b.from, b.to)).toBe('SELECT 2\n  FROM dual')
    expect(b.line).toBe(3)
  })
})

describe('splitScript: PL/SQL 블록', () => {
  const block = 'DECLARE\n  n NUMBER := 1;\nBEGIN\n  DBMS_OUTPUT.PUT_LINE(n);\nEND;'

  it('블록 안의 세미콜론에서 나누지 않고 END;까지 하나로', () => {
    expect(splitScript(`${block}\n/\nSELECT 1 FROM dual;`).map((p) => [p.kind, p.text])).toEqual([
      ['plsql', block],
      ['sql', 'SELECT 1 FROM dual'],
    ])
  })

  it('/가 없으면 끝까지 블록이다', () => {
    expect(texts(`BEGIN\n  NULL;\nEND;`)).toEqual(['BEGIN\n  NULL;\nEND;'])
  })

  it('CREATE PROCEDURE·FUNCTION·PACKAGE·TRIGGER·TYPE도 블록이다', () => {
    for (const head of [
      'CREATE OR REPLACE PROCEDURE p IS',
      'create function f return number as',
      'CREATE OR REPLACE PACKAGE BODY pkg AS',
      'CREATE OR REPLACE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW',
      'CREATE OR REPLACE EDITIONABLE TYPE BODY point AS',
    ]) {
      const doc = `${head}\nBEGIN\n  NULL;\nEND;\n/\nSELECT 1 FROM dual;`
      expect(splitScript(doc).map((p) => p.kind)).toEqual(['plsql', 'sql'])
    }
  })

  it('CREATE TABLE 같은 일반 문장은 세미콜론에서 끝난다', () => {
    expect(splitScript('CREATE TABLE t (x NUMBER);\nCREATE VIEW v AS SELECT 1 x FROM dual;').map((p) => p.kind)).toEqual(['sql', 'sql'])
  })

  it('블록 앞의 주석은 블록 판단을 막지 않는다', () => {
    expect(splitScript('-- 출력 연습\nBEGIN\n  NULL;\nEND;\n/').map((p) => p.kind)).toEqual(['plsql'])
  })
})

describe('splitScript: SQL*Plus 명령', () => {
  it('줄 하나로 끝나고 세미콜론이 없어도 된다', () => {
    const pieces = splitScript('SET SERVEROUTPUT ON\nEXEC add_one(1)\nSELECT 1 FROM dual;\nshow errors')
    expect(pieces.map((p) => [p.kind, p.text])).toEqual([
      ['sqlplus', 'SET SERVEROUTPUT ON'],
      ['sqlplus', 'EXEC add_one(1)'],
      ['sql', 'SELECT 1 FROM dual'],
      ['sqlplus', 'show errors'],
    ])
  })

  it('SELECT 안의 줄 시작 단어는 명령이 아니다', () => {
    expect(splitScript('SELECT a\nset_flag FROM t;').map((p) => p.kind)).toEqual(['sql'])
  })
})

describe('toRunnable', () => {
  const one = (doc: string) => toRunnable(splitScript(doc)[0])

  it('SQL·PL/SQL은 그대로', () => {
    expect(one('SELECT 1 FROM dual;')).toEqual({ sql: 'SELECT 1 FROM dual' })
    expect(one('BEGIN NULL; END;')).toEqual({ sql: 'BEGIN NULL; END;' })
  })

  it('EXEC는 익명 블록으로 바꾼다', () => {
    expect(one('EXEC add_one(1)')).toEqual({ sql: 'BEGIN add_one(1); END;' })
    expect(one('execute pkg.run;')).toEqual({ sql: 'BEGIN pkg.run; END;' })
  })

  it('출력과 오류는 늘 보이므로 SET SERVEROUTPUT·SHOW ERRORS는 안내만', () => {
    expect(one('SET SERVEROUTPUT ON SIZE UNLIMITED')).toEqual({ note: 'DBMS_OUTPUT 출력은 항상 보여 주므로 따로 켤 필요가 없습니다' })
    expect(one('SHOW ERRORS')).toEqual({ note: '컴파일 오류는 프로그램을 만들 때 자동으로 보여 줍니다' })
  })

  it('그 밖의 SQL*Plus 명령은 실행하지 않는다고 알린다', () => {
    expect(one('SPOOL out.txt')).toEqual({ note: 'SPOOL: SQL*Plus 명령이라 실행하지 않습니다' })
  })
})

describe('pieceAt', () => {
  const doc = 'SELECT 1 FROM dual;\n\nBEGIN\n  NULL;\nEND;\n/\nSELECT 3 FROM dual'

  it('커서가 있는 문장을 고른다', () => {
    expect(pieceAt(doc, 3)?.text).toBe('SELECT 1 FROM dual')
    expect(pieceAt(doc, doc.indexOf('NULL'))?.kind).toBe('plsql')
    expect(pieceAt(doc, doc.length)?.text).toBe('SELECT 3 FROM dual')
  })

  it('문장 끝(세미콜론 바로 뒤)이나 문장 사이 빈 줄이면 앞 문장', () => {
    expect(pieceAt(doc, doc.indexOf(';') + 1)?.text).toBe('SELECT 1 FROM dual')
    expect(pieceAt(doc, doc.indexOf('\n\n') + 1)?.text).toBe('SELECT 1 FROM dual')
  })

  it('맨 앞 빈 줄이면 첫 문장, 아무것도 없으면 null', () => {
    expect(pieceAt('\n\nSELECT 1 FROM dual', 0)?.text).toBe('SELECT 1 FROM dual')
    expect(pieceAt('  ', 1)).toBeNull()
  })
})

describe('sourceLine: 컴파일 오류 줄 번호를 입력창 줄로', () => {
  it('프로시저·함수·패키지는 이름을 쓴 줄이 1번 줄', () => {
    const doc = 'SELECT 1 FROM dual;\n\nCREATE OR REPLACE\nPROCEDURE p IS\nBEGIN\n  x;\nEND;\n/'
    const p = splitScript(doc)[1]
    expect(sourceLine(p)).toBe(4)
  })

  it('트리거는 본문(DECLARE·BEGIN)이 1번 줄', () => {
    const p = splitScript('CREATE OR REPLACE TRIGGER trg\nBEFORE INSERT ON t\nFOR EACH ROW\nBEGIN\n  x;\nEND;')[0]
    expect(sourceLine(p)).toBe(4)
  })

  it('프로그램을 만드는 문장이 아니면 null', () => {
    expect(sourceLine(splitScript('BEGIN NULL; END;')[0])).toBeNull()
    expect(sourceLine(splitScript('SELECT 1 FROM dual')[0])).toBeNull()
  })
})

describe('dangerOf: 실행 전에 확인할 문장', () => {
  it('DROP·TRUNCATE는 되돌릴 수 없다고 알린다', () => {
    expect(dangerOf('DROP TABLE orders')).toBe('DROP TABLE orders: 지운 것은 롤백으로 되돌릴 수 없습니다')
    expect(dangerOf('  truncate table orders')).toBe('TRUNCATE TABLE orders: 모든 행이 지워지며 롤백으로 되돌릴 수 없습니다')
    expect(dangerOf('DROP TABLE IF EXISTS h2_orders')).toBe('DROP TABLE h2_orders: 지운 것은 롤백으로 되돌릴 수 없습니다')
  })

  it('WHERE 없는 DELETE·UPDATE는 모든 행에 적용된다고 알린다', () => {
    expect(dangerOf('DELETE FROM orders')).toBe('DELETE FROM orders: WHERE가 없어 모든 행이 지워집니다')
    expect(dangerOf("UPDATE orders SET amount = (SELECT MAX(x) FROM t WHERE y = 1)")).toBe(
      'UPDATE orders: WHERE가 없어 모든 행이 바뀝니다',
    )
  })

  it('조건이 있거나 다른 문장이면 묻지 않는다', () => {
    expect(dangerOf('DELETE FROM orders WHERE order_id = 1')).toBeNull()
    expect(dangerOf("UPDATE orders SET note = 'DROP TABLE x' WHERE id = 1")).toBeNull()
    expect(dangerOf('SELECT * FROM orders -- DROP TABLE orders')).toBeNull()
    expect(dangerOf('CREATE TABLE t (x NUMBER)')).toBeNull()
    expect(dangerOf("BEGIN DELETE FROM t; END;")).toBeNull()
  })
})
