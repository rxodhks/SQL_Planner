import { describe, expect, it } from 'vitest'
import { acceptCommand, bindRefs, prepareBinds, printCommand, variableCommand } from './binds'

describe('bindRefs: SQL·PL/SQL 안의 바인드 변수(:이름)', () => {
  it('문자열·주석·:= 대입·따옴표 이름은 빼고, 나온 순서대로', () => {
    const sql = "BEGIN :total := :a + :B; v := 'HH24:MI'; /* :no */ -- :no\n DBMS_OUTPUT.PUT_LINE(:a); END;"
    expect(bindRefs(sql).map((r) => r.name)).toEqual(['total', 'a', 'B', 'a'])
  })
  it(':1 같은 숫자 이름도', () => {
    expect(bindRefs('SELECT * FROM t WHERE a = :1 AND b = :2').map((r) => r.name)).toEqual(['1', '2'])
  })
  it('프로그램을 만드는 문장(트리거의 :NEW 등)에서는 바인드로 보지 않는다', () => {
    expect(bindRefs('CREATE OR REPLACE TRIGGER t AFTER INSERT ON x FOR EACH ROW BEGIN INSERT INTO y VALUES (:NEW.n); END;')).toEqual([])
  })
})

describe('prepareBinds: 바인드 변수를 ?로 바꾸고 값을 순서대로', () => {
  const vars = new Map([
    ['TOTAL', { type: 'NUMBER', value: null }],
    ['A', { type: 'NUMBER', value: 3 }],
    ['C', { type: 'REFCURSOR', value: null }],
  ])
  it('SQL은 나오는 자리마다 ?, 값은 IN으로', () => {
    const p = prepareBinds('SELECT * FROM t WHERE a = :a OR b = :a', 'sql', vars, new Map())
    expect(p.sql).toBe('SELECT * FROM t WHERE a = ? OR b = ?')
    expect(p.params).toEqual([
      { type: 'NUMBER', value: 3, out: false },
      { type: 'NUMBER', value: 3, out: false },
    ])
    expect(p.outs).toEqual([])
  })
  it('PL/SQL은 이름마다 지역 변수 하나(같은 이름은 같은 변수), 끝나면 값을 돌려받는다. 줄 번호는 그대로', () => {
    const block = 'BEGIN\n  :total := :a + :a;\n  OPEN :c FOR SELECT 1 FROM dual;\nEND;'
    const p = prepareBinds(block, 'plsql', vars, new Map())
    expect(p.sql.split('\n')).toHaveLength(block.split('\n').length)
    expect(p.sql).toBe(
      'DECLARE sqlp_b1 NUMBER := ?; sqlp_b2 NUMBER := ?; sqlp_b3 SYS_REFCURSOR; BEGIN BEGIN\n  sqlp_b1 := sqlp_b2 + sqlp_b2;\n  OPEN sqlp_b3 FOR SELECT 1 FROM dual;\nEND; ? := sqlp_b1; ? := sqlp_b2; ? := sqlp_b3; END;',
    )
    expect(p.params).toEqual([
      { type: 'NUMBER', value: null, out: false },
      { type: 'NUMBER', value: 3, out: false },
      { type: 'NUMBER', value: null, out: true },
      { type: 'NUMBER', value: null, out: true },
      { type: 'REFCURSOR', value: null, out: true },
    ])
    expect(p.outs).toEqual(['TOTAL', 'A', 'C'])
  })
  it('선언하지 않은 바인드는 받은 값을 글자로(빈 값은 NULL) 넘기고 돌려받지 않는다', () => {
    const p = prepareBinds('BEGIN DBMS_OUTPUT.PUT_LINE(:who); END;', 'plsql', new Map(), new Map([['WHO', 'kim'], ]))
    expect(p.sql).toBe('DECLARE sqlp_b1 VARCHAR2(32767) := ?; BEGIN BEGIN DBMS_OUTPUT.PUT_LINE(sqlp_b1); END; END;')
    expect(p.params).toEqual([{ type: 'VARCHAR2', value: 'kim', out: false }])
    expect(p.outs).toEqual([])
    expect(prepareBinds('SELECT :x FROM dual', 'sql', new Map(), new Map([['X', '']])).params).toEqual([{ type: 'VARCHAR2', value: null, out: false }])
  })
  it('바인드가 없으면 그대로', () => {
    expect(prepareBinds('SELECT 1 FROM dual', 'sql', vars, new Map())).toEqual({ sql: 'SELECT 1 FROM dual', params: [], outs: [] })
  })
})

describe('VARIABLE·PRINT·ACCEPT', () => {
  it('VARIABLE 이름 타입(길이 기본값은 SQL*Plus처럼)', () => {
    expect(variableCommand('VARIABLE total NUMBER')).toEqual({ kind: 'declare', name: 'TOTAL', type: 'NUMBER' })
    expect(variableCommand('var msg varchar2(30)')).toEqual({ kind: 'declare', name: 'MSG', type: 'VARCHAR2(30)' })
    expect(variableCommand('VAR s VARCHAR2')).toEqual({ kind: 'declare', name: 'S', type: 'VARCHAR2(1)' })
    expect(variableCommand('VARIABLE c REFCURSOR')).toEqual({ kind: 'declare', name: 'C', type: 'REFCURSOR' })
    expect(variableCommand('VARIABLE x')).toEqual({ kind: 'show', name: 'X' })
    expect(variableCommand('VARIABLE')).toEqual({ kind: 'list' })
    expect(variableCommand('VARIABLE x DATE')).toEqual({ kind: 'error', message: 'VARIABLE: DATE 타입은 바인드 변수로 쓸 수 없습니다(NUMBER·VARCHAR2·CHAR·NCHAR·NVARCHAR2·CLOB·NCLOB·BINARY_FLOAT·BINARY_DOUBLE·REFCURSOR)' })
  })
  it('PRINT 이름들(없으면 모두)', () => {
    expect(printCommand('PRINT total msg')).toEqual(['TOTAL', 'MSG'])
    expect(printCommand('print')).toEqual([])
    expect(printCommand('PRINT :total')).toEqual(['TOTAL'])
  })
  it('ACCEPT 이름 [타입] [DEFAULT] [PROMPT] [HIDE]', () => {
    expect(acceptCommand("ACCEPT dept NUMBER DEFAULT 10 PROMPT '부서 번호: ' HIDE")).toEqual({
      name: 'dept',
      type: 'NUMBER',
      initial: '10',
      prompt: '부서 번호: ',
      hide: true,
    })
    expect(acceptCommand('ACC name')).toEqual({ name: 'name', type: 'CHAR', initial: '', prompt: null, hide: false })
    expect(acceptCommand("accept d char prompt \"이름?\"")).toEqual({ name: 'd', type: 'CHAR', initial: '', prompt: '이름?', hide: false })
    expect(acceptCommand('SET X')).toBeNull()
  })
})
