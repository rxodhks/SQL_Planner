import { describe, expect, it } from 'vitest'
import { defineCommand, planSubstitution, substitutionNames } from './substitution'

const userBlock = `DECLARE
  v_num1 NUMBER := &숫자입력;
  v_num2 NUMBER := &숫자입력;
  v_sum NUMBER;
BEGIN
  v_sum := v_num1 + v_num2;
  DBMS_OUTPUT.PUT_LINE(v_sum);
END;`

describe('planSubstitution: SQL*Plus·SQL Developer의 치환 변수', () => {
  it('&이름은 나올 때마다 묻는다(같은 이름이 두 번이면 두 번)', () => {
    const plan = planSubstitution(userBlock, new Map())
    expect(plan.asks).toEqual([
      { name: '숫자입력', sticky: false, nth: 1 },
      { name: '숫자입력', sticky: false, nth: 2 },
    ])
    const out = plan.apply(['3', '5'])
    expect(out.sql).toContain('v_num1 NUMBER := 3;')
    expect(out.sql).toContain('v_num2 NUMBER := 5;')
    expect(out.sql).not.toContain('&')
    expect(out.defined.size).toBe(0)
  })

  it('&&이름은 한 번만 묻고 같은 이름에 다시 쓰며, 이후 실행을 위해 정의해 둔다', () => {
    const plan = planSubstitution('SELECT &&col, &&col FROM &&tab WHERE &&COL > 0', new Map())
    expect(plan.asks).toEqual([
      { name: 'col', sticky: true, nth: 1 },
      { name: 'tab', sticky: true, nth: 1 },
    ])
    const out = plan.apply(['sal', 'emp'])
    expect(out.sql).toBe('SELECT sal, sal FROM emp WHERE sal > 0')
    expect([...out.defined]).toEqual([
      ['COL', 'sal'],
      ['TAB', 'emp'],
    ])
    // 정의된 이름은 &로 써도 묻지 않는다(대소문자 구분 없음)
    const again = planSubstitution('SELECT &Col FROM &tab', out.defined)
    expect(again.asks).toEqual([])
    expect(again.apply([]).sql).toBe('SELECT sal FROM emp')
  })

  it('이름 뒤의 마침표는 이름의 끝이고 지워진다', () => {
    const plan = planSubstitution('SELECT * FROM emp&suffix._2', new Map())
    expect(plan.apply(['01']).sql).toBe('SELECT * FROM emp01_2')
  })

  it('따옴표 안에서도 바꾼다(글자 값은 따옴표를 SQL에 쓴다)', () => {
    const plan = planSubstitution("SELECT * FROM emp WHERE ename = '&name'", new Map())
    expect(plan.asks.map((a) => a.name)).toEqual(['name'])
    expect(plan.apply(['KING']).sql).toBe("SELECT * FROM emp WHERE ename = 'KING'")
  })

  it('이름이 없는 &는 그대로 둔다', () => {
    const plan = planSubstitution("SELECT 'A & B', 'x&' FROM dual", new Map())
    expect(plan.asks).toEqual([])
    expect(plan.apply([]).sql).toBe("SELECT 'A & B', 'x&' FROM dual")
  })

  it('넣은 값에 &가 있어도 다시 바꾸지 않는다', () => {
    const plan = planSubstitution("SELECT '&a' FROM dual", new Map())
    expect(plan.apply(['&b']).sql).toBe("SELECT '&b' FROM dual")
  })
})

describe('defineCommand: DEFINE·UNDEFINE·SET DEFINE', () => {
  it('DEFINE 이름 = 값(따옴표는 벗긴다)', () => {
    expect(defineCommand('DEFINE dept = 10')).toEqual({ kind: 'define', name: 'DEPT', value: '10' })
    expect(defineCommand("define name = 'KING'")).toEqual({ kind: 'define', name: 'NAME', value: 'KING' })
    expect(defineCommand('DEF  x="a b"')).toEqual({ kind: 'define', name: 'X', value: 'a b' })
  })
  it('DEFINE 이름은 값을 보여 달라는 것', () => {
    expect(defineCommand('DEFINE dept')).toEqual({ kind: 'show', name: 'DEPT' })
  })
  it('UNDEFINE 이름 여럿', () => {
    expect(defineCommand('UNDEFINE a b')).toEqual({ kind: 'undefine', names: ['A', 'B'] })
  })
  it('SET DEFINE OFF·ON', () => {
    expect(defineCommand('SET DEFINE OFF')).toEqual({ kind: 'switch', on: false })
    expect(defineCommand('set def on')).toEqual({ kind: 'switch', on: true })
  })
  it('그 밖의 명령은 모른다', () => {
    expect(defineCommand('SET SERVEROUTPUT ON')).toBeNull()
    expect(defineCommand('PROMPT hi')).toBeNull()
  })
})

describe('substitutionNames: 문장에 있는 치환 변수 이름(중복 없이, 쓴 그대로)', () => {
  it('이름만 모은다', () => {
    expect(substitutionNames(userBlock)).toEqual(['숫자입력'])
    expect(substitutionNames('SELECT &&a, &b., &A FROM t')).toEqual(['a', 'b'])
    expect(substitutionNames("SELECT 'A & B' FROM dual")).toEqual([])
  })
})
