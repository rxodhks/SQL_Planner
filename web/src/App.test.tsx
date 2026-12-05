import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as api from './api'
import { EditorView } from '@codemirror/view'
import { undo } from '@codemirror/commands'
import App from './App'

vi.mock('./api')

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.getSession).mockResolvedValue({ connected: false })
  // 캔버스가 입력 뒤 150ms에 대표 행을 묻는다. 가짜도 항상 Promise를 돌려줘야 테스트가 끝난 뒤 오류가 나지 않는다.
  vi.mocked(api.sampleTable).mockResolvedValue({ table: '', columns: [], rows: [] })
  vi.mocked(api.sampleSubquery).mockResolvedValue({ columns: [], rows: [], total: 0 })
  // 0행 진단은 이 파일의 관심사가 아니다: 답하지 않은 채로 둔다
  vi.mocked(api.diagnoseEmpty).mockReturnValue(new Promise(() => {}))
  vi.mocked(api.traceRow).mockReturnValue(new Promise(() => {}))
  vi.mocked(api.profileTable).mockReturnValue(new Promise(() => {}))
  vi.mocked(api.sampleJoin).mockResolvedValue({
    left: { table: '', columns: [] },
    right: { table: '', columns: [] },
    matched: [],
    leftOnly: [],
    rightOnly: [],
  })
})

describe('App layout', () => {
  it('renders every panel of the main screen', () => {
    render(<App />)
    for (const name of ['SQL 입력', '변화', '결과', '테이블', '관계도']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument()
    }
  })
})

const H2 = { connected: true, engine: 'H2', engineLabel: '내장 H2 · 오라클식', label: '/home/me/.sql-planner/h2' }

describe('App session header', () => {
  it('starts on the built-in engine, ready to run', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    render(<App />)
    const header = screen.getByRole('banner')
    expect(await within(header).findByText('내장 H2 · 오라클식')).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: '엔진 변경' })).toBeInTheDocument()
    // 실행·커밋·롤백은 쿼리 입력창 왼쪽 위 툴바에 있다(상단 바에는 없다).
    const toolbar = screen.getByRole('toolbar', { name: '쿼리 실행' })
    expect(within(toolbar).getByRole('button', { name: '실행' })).toBeEnabled()
    expect(within(toolbar).getByRole('button', { name: '실행' })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter')
    expect(within(header).queryByRole('button', { name: /실행/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'SQL 입력' })).getByRole('toolbar')).toBe(toolbar)
  })

  it('shows a disconnected state with run, commit and rollback disabled', async () => {
    render(<App />)
    const header = screen.getByRole('banner')
    expect(await within(header).findByText('연결 안 됨')).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: /^연결$/ })).toBeInTheDocument()
    const toolbar = screen.getByRole('toolbar', { name: '쿼리 실행' })
    expect(within(toolbar).getByRole('button', { name: '실행' })).toBeDisabled()
    expect(within(toolbar).getByRole('button', { name: '커밋' })).toBeDisabled()
    expect(within(toolbar).getByRole('button', { name: '실행 계획' })).toBeDisabled()
    expect(within(toolbar).getByRole('button', { name: '롤백' })).toBeDisabled()
  })

  it('switches engine from the header', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.connect).mockResolvedValue({
      connected: true,
      engine: 'ORACLE',
      engineLabel: '오라클',
      label: 'scott@localhost:1521/XE',
    })
    render(<App />)
    const header = screen.getByRole('banner')
    await userEvent.click(await within(header).findByRole('button', { name: '엔진 변경' }))
    await userEvent.click(screen.getByRole('radio', { name: /^오라클/ }))
    await userEvent.type(screen.getByLabelText('사용자 이름'), 'scott')
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '연결' }))
    expect(await within(header).findByText('오라클')).toBeInTheDocument()
    expect(within(header).getByText('scott@localhost:1521/XE')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('disconnects and offers to connect again', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.disconnect).mockResolvedValue({ connected: false })
    render(<App />)
    const header = screen.getByRole('banner')
    await userEvent.click(await within(header).findByRole('button', { name: '연결 해제' }))
    expect(await within(header).findByText('연결 안 됨')).toBeInTheDocument()
    expect(within(header).getByRole('button', { name: /^연결$/ })).toBeInTheDocument()
  })
})

describe('App query run', () => {
  async function connected() {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
  }

  it('runs the editor SQL and shows the result', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({
      columns: ['DUMMY'],
      rows: [['X']],
      truncated: false,
      updateCount: null,
      elapsedMs: 5,
    })
    await connected()
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(api.runQuery).toHaveBeenCalledWith('SELECT * FROM dual')
    const results = screen.getByRole('region', { name: '결과' })
    expect(await within(results).findByRole('cell', { name: 'X' })).toBeInTheDocument()
  })

  it('DuckDB에서 커밋하지 않은 변경이 있으면 변화 칸이 커밋된 데이터로 계산한다고 알리고, 커밋하면 지운다', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ columns: [], rows: [], truncated: false, updateCount: 1, elapsedMs: 5, canvasCommittedOnly: true })
    vi.mocked(api.commit).mockResolvedValue()
    await connected()
    const canvas = screen.getByRole('region', { name: '변화' })
    expect(within(canvas).queryByText(/커밋된 데이터로 계산합니다/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(await within(canvas).findByText(/커밋하지 않은 변경이 있어 변화 칸은 커밋된 데이터로 계산합니다/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '커밋' }))
    await waitFor(() => expect(within(canvas).queryByText(/커밋된 데이터로 계산합니다/)).toBeNull())
  })

  it('실행이 오류로 끝나면 세션에 다시 물어 알림을 맞춘다(DuckDB는 오류로 트랜잭션이 취소된다)', async () => {
    vi.mocked(api.runQuery).mockResolvedValueOnce({ columns: [], rows: [], truncated: false, updateCount: 1, elapsedMs: 5, canvasCommittedOnly: true })
    await connected()
    const canvas = screen.getByRole('region', { name: '변화' })
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await within(canvas).findByText(/커밋된 데이터로 계산합니다/)
    vi.mocked(api.runQuery).mockRejectedValueOnce(new Error('Conversion Error'))
    vi.mocked(api.getSession).mockResolvedValue({ connected: true, engine: 'DUCKDB', canvasCommittedOnly: false })
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await waitFor(() => expect(within(canvas).queryByText(/커밋된 데이터로 계산합니다/)).toBeNull())
  })

  it('실행 계획 버튼: 커서가 있는 문장의 실제 실행 계획을 받아 결과 칸에 DB가 준 그대로 보여 준다', async () => {
    vi.mocked(api.explainSql).mockResolvedValue({
      source: "DBMS_XPLAN.DISPLAY_CURSOR(sql_id, child, 'ALLSTATS LAST +COST +PREDICATE')",
      columns: ['Starts', 'E-Rows', 'A-Rows', 'A-Time(µs)', 'Cost'],
      nodes: [
        { id: 0, parent: null, depth: 0, operation: 'SELECT STATEMENT', object: null, predicates: [], values: { Starts: 1, 'E-Rows': null, 'A-Rows': 1, 'A-Time(µs)': 5, Cost: 2 } },
        { id: 1, parent: 0, depth: 1, operation: 'FAST DUAL', object: null, predicates: [], values: { Starts: 1, 'E-Rows': 1, 'A-Rows': 1, 'A-Time(µs)': 1, Cost: 2 } },
      ],
      text: 'SQL_ID  x, child number 0',
      rolledBack: false,
      notes: [],
    })
    await connected()
    await userEvent.click(screen.getByRole('button', { name: '실행 계획' }))
    expect(api.explainSql).toHaveBeenCalledWith('SELECT * FROM dual')
    expect(api.runQuery).not.toHaveBeenCalled()
    const results = screen.getByRole('region', { name: '결과' })
    expect(await within(results).findByText('FAST DUAL')).toBeInTheDocument()
    expect(within(results).getByRole('columnheader', { name: 'A-Rows' })).toBeInTheDocument()
  })

  it('실행 계획을 세우지 못하면 그 오류를 보여 준다', async () => {
    vi.mocked(api.explainSql).mockRejectedValue(new Error('실행 계획은 조회와 INSERT·UPDATE·DELETE·MERGE 문장만 볼 수 있습니다'))
    await connected()
    await userEvent.click(screen.getByRole('button', { name: '실행 계획' }))
    expect(await screen.findByText('실행 계획은 조회와 INSERT·UPDATE·DELETE·MERGE 문장만 볼 수 있습니다')).toBeInTheDocument()
  })

  it('disables run while a query is running', async () => {
    vi.mocked(api.runQuery).mockReturnValue(new Promise(() => {}))
    await connected()
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(screen.getByRole('button', { name: '실행' })).toBeDisabled()
    expect(screen.getByText('실행 중…')).toBeInTheDocument()
  })

  it('shows the error and allows running again', async () => {
    vi.mocked(api.runQuery).mockRejectedValueOnce(new Error('ORA-00942: table or view does not exist'))
    await connected()
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('ORA-00942')
    expect(screen.getByRole('button', { name: '실행' })).toBeEnabled()
  })
})

describe('App statements and scripts', () => {
  async function connectedWith(doc: string, cursor = doc.length) {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: cursor }, userEvent: 'input.type' })
    })
  }
  const tools = () => within(screen.getByRole('toolbar', { name: '쿼리 실행' }))
  const ok = { columns: [], rows: [], truncated: false, updateCount: 0, elapsedMs: 1 }

  const doc = () => EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!.state.doc.toString()

  it('정렬: 글 전체를 절마다 나눠 들여 쓰고, Ctrl+Z로 되돌린다', async () => {
    await connectedWith('select a, b from t where x=1')
    await userEvent.click(tools().getByRole('button', { name: '정렬' }))
    expect(doc()).toBe('select\n  a,\n  b\nfrom\n  t\nwhere\n  x = 1')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => {
      undo(view)
    })
    expect(doc()).toBe('select a, b from t where x=1')
  })

  it('정렬: 고른 부분만', async () => {
    await connectedWith('select 1 from dual;\nselect a,b from t;')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => view.dispatch({ selection: { anchor: 20, head: 37 } }))
    await userEvent.click(tools().getByRole('button', { name: '정렬' }))
    expect(doc()).toBe('select 1 from dual;\nselect\n  a,\n  b\nfrom\n  t;')
  })

  it('정렬: Shift+Alt+F, 읽지 못하는 글은 그대로 두고 이유를 알린다', async () => {
    await connectedWith("select 'oops from dual")
    act(() => screen.getByRole('textbox', { name: 'SQL 입력창' }).focus())
    await userEvent.keyboard('{Shift>}{Alt>}f{/Alt}{/Shift}')
    expect(doc()).toBe("select 'oops from dual")
    expect(screen.getByRole('status').textContent).toMatch(/^정렬하지 않았습니다: /)
  })

  const tabs = () => within(screen.getByRole('tablist', { name: '쿼리 탭' }))

  it('탭: 새 탭은 빈 입력창, 탭을 오가면 각자의 SQL과 결과가 돌아온다', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ columns: ['N'], rows: [[1]], truncated: false, updateCount: -1, elapsedMs: 1 })
    await connectedWith('SELECT 1 AS n FROM dual')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    expect(await screen.findByRole('columnheader', { name: 'N' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '새 쿼리 탭' }))
    expect(tabs().getByRole('tab', { name: '쿼리 2' })).toHaveAttribute('aria-selected', 'true')
    expect(doc()).toBe('')
    expect(screen.getByText('쿼리를 실행하면 결과가 여기에 표시됩니다')).toBeInTheDocument()
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => view.dispatch({ changes: { from: 0, insert: 'SELECT 2 FROM dual' }, userEvent: 'input.type' }))
    await userEvent.click(tabs().getByRole('tab', { name: '쿼리 1' }))
    expect(doc()).toBe('SELECT 1 AS n FROM dual')
    expect(screen.getByRole('columnheader', { name: 'N' })).toBeInTheDocument()
    await userEvent.click(tabs().getByRole('tab', { name: '쿼리 2' }))
    expect(doc()).toBe('SELECT 2 FROM dual')
  })

  it('탭: 탭 줄과 기능 버튼 줄은 따로(탭이 늘어도 버튼이 밀리지 않게)', async () => {
    await connectedWith('SELECT 1 FROM dual')
    const tablist = screen.getByRole('tablist', { name: '쿼리 탭' })
    const toolbar = screen.getByRole('toolbar', { name: '쿼리 실행' })
    const tabRow = tablist.parentElement!
    expect(tabRow.contains(toolbar)).toBe(false)
    // +와 다시 열기는 탭과 함께 스크롤되지 않게 탭 목록 밖(탭 줄 오른쪽 끝)에 있다
    expect(tablist.contains(screen.getByRole('button', { name: '새 쿼리 탭' }))).toBe(false)
    expect(tabRow.contains(screen.getByRole('button', { name: '새 쿼리 탭' }))).toBe(true)
    // 탭 줄이 기능 버튼 줄보다 먼저 온다
    expect(tabRow.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('탭: 탭이 넘치면 마우스 휠(세로)로도 탭 줄을 옆으로 넘긴다', async () => {
    await connectedWith('SELECT 1 FROM dual')
    const tablist = screen.getByRole('tablist', { name: '쿼리 탭' })
    fireEvent.wheel(tablist, { deltaY: 120 })
    expect(tablist.scrollLeft).toBe(120)
    fireEvent.wheel(tablist, { deltaY: -50 })
    expect(tablist.scrollLeft).toBe(70)
    // 가로 휠(트랙패드)은 브라우저에 맡긴다
    fireEvent.wheel(tablist, { deltaX: 30, deltaY: 0 })
    expect(tablist.scrollLeft).toBe(70)
  })

  it('탭: 닫고 다시 열기, 두 번 눌러 이름 바꾸기', async () => {
    await connectedWith('SELECT 1 FROM dual')
    expect(tabs().queryByRole('button', { name: '쿼리 1 탭 닫기' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '새 쿼리 탭' }))
    await userEvent.click(tabs().getByRole('button', { name: '쿼리 2 탭 닫기' }))
    expect(tabs().queryByRole('tab', { name: '쿼리 2' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '닫은 탭 다시 열기' }))
    expect(tabs().getByRole('tab', { name: '쿼리 2' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.dblClick(tabs().getByRole('tab', { name: '쿼리 2' }))
    // 이름 칸이 열리면 글이 모두 골라져 있어 바로 입력하면 바뀐다
    // (userEvent.type은 먼저 누르는데, jsdom은 모든 요소 크기가 0이라 크기 조절 손잡이가 눌린 것으로 잡혀 초점을 가져간다)
    expect(screen.getByRole('textbox', { name: '탭 이름' })).toHaveFocus()
    await userEvent.keyboard('매출 집계{Enter}')
    expect(tabs().getByRole('tab', { name: '매출 집계' })).toBeInTheDocument()
  })

  it('결과 비교: 한 결과를 기준으로 두고, 다른 탭의 결과를 DB로 비교한다', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ columns: ['ID'], rows: [[1]], truncated: false, updateCount: -1, elapsedMs: 1 })
    vi.mocked(api.compareResults).mockResolvedValue({
      columns: ['ID'],
      otherColumns: ['ID'],
      baseRows: 3,
      otherRows: 3,
      same: 3,
      differentGroups: 0,
      rows: [],
      truncated: false,
      elapsedMs: 4,
    })
    await connectedWith('SELECT id FROM t')
    const panel = () => within(screen.getByRole('region', { name: '결과' }))
    expect(panel().queryByRole('button', { name: '비교 기준으로' })).toBeNull()
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    await panel().findByRole('columnheader', { name: 'ID' })
    await userEvent.click(panel().getByRole('button', { name: '비교 기준으로' }))
    expect(panel().getByText('기준: 쿼리 1')).toBeInTheDocument()
    // 기준 결과 자체와는 비교하지 않는다
    expect(panel().queryByRole('button', { name: '기준과 비교' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: '새 쿼리 탭' }))
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => view.dispatch({ changes: { from: 0, insert: 'SELECT id FROM t ORDER BY id DESC' }, userEvent: 'input.type' }))
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    await panel().findByRole('columnheader', { name: 'ID' })
    await userEvent.click(panel().getByRole('button', { name: '기준과 비교' }))
    expect(api.compareResults).toHaveBeenCalledWith('SELECT id FROM t', 'SELECT id FROM t ORDER BY id DESC')
    expect(await panel().findByText('두 결과가 같습니다')).toBeInTheDocument()
    expect(panel().getByText(/기준\(쿼리 1\) 3행 · 비교\(쿼리 2\) 3행/)).toBeInTheDocument()
    await userEvent.click(panel().getByRole('button', { name: '비교 기준 지우기' }))
    expect(panel().queryByText('기준: 쿼리 1')).toBeNull()
  })

  it('결과 비교: 데이터를 바꾼 결과(행이 없는 결과)는 기준으로 둘 수 없다', async () => {
    vi.mocked(api.runQuery).mockResolvedValueOnce(ok)
    await connectedWith('DELETE FROM t WHERE 1 = 0')
    const panel = () => within(screen.getByRole('region', { name: '결과' }))
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    await panel().findByText('실행되었습니다')
    expect(panel().queryByRole('button', { name: '비교 기준으로' })).toBeNull()
  })

  it('치환 변수: &이름마다 값을 묻고 바꾼 SQL을 보낸다(같은 이름이 두 번이면 두 번)', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ ...ok, output: ['8'] })
    await connectedWith(`DECLARE
  v_num1 NUMBER := &숫자입력;
  v_num2 NUMBER := &숫자입력;
  v_sum NUMBER;
BEGIN
  v_sum := v_num1 + v_num2;
  DBMS_OUTPUT.PUT_LINE(v_sum);
END;`)
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    const dialog = await screen.findByRole('dialog', { name: '치환 변수 입력' })
    expect(api.runQuery).not.toHaveBeenCalled()
    await userEvent.type(within(dialog).getByRole('textbox', { name: '숫자입력 (1번째)' }), '3{Enter}')
    await userEvent.type(within(dialog).getByRole('textbox', { name: '숫자입력 (2번째)' }), '5{Enter}')
    await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1))
    const sent = vi.mocked(api.runQuery).mock.calls[0][0]
    expect(sent).toContain('v_num1 NUMBER := 3;')
    expect(sent).toContain('v_num2 NUMBER := 5;')
    expect(sent).not.toContain('&')
    expect(screen.queryByRole('dialog', { name: '치환 변수 입력' })).toBeNull()
  })

  it('치환 변수: 취소하면 실행하지 않는다', async () => {
    await connectedWith('SELECT * FROM emp WHERE deptno = &dept')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    await screen.findByRole('dialog', { name: '치환 변수 입력' })
    await userEvent.keyboard('{Escape}')
    expect(api.runQuery).not.toHaveBeenCalled()
    expect(await screen.findByText('실행을 취소했습니다')).toBeInTheDocument()
  })

  it('치환 변수: 스크립트의 DEFINE 값은 묻지 않고 쓰며, SET DEFINE OFF면 &를 그대로 보낸다', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith("DEFINE dept = 10\nSELECT * FROM emp WHERE deptno = &dept;\nSET DEFINE OFF\nSELECT 'A&B' FROM dual;")
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('dialog', { name: '치환 변수 입력' })).toBeNull()
    expect(vi.mocked(api.runQuery).mock.calls.map((c) => c[0])).toEqual(['SELECT * FROM emp WHERE deptno = 10', "SELECT 'A&B' FROM dual"])
  })

  it('치환 변수: 변화 칸은 값을 넣기 전에는 미리 실행하지 않고 이유를 알린다', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'T', columns: [{ name: 'A', type: 'NUMBER' }] }])
    vi.mocked(api.listRelations).mockResolvedValue([])
    render(<App />)
    await within(screen.getByRole('region', { name: '테이블' })).findByRole('button', { name: /^T$/ })
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    const sql = 'SELECT a FROM t WHERE a = &값'
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sql }, selection: { anchor: sql.length }, userEvent: 'input.type' })
    })
    const canvas = screen.getByRole('region', { name: '변화' })
    expect(await within(canvas).findByText('치환 변수(&값)는 실행할 때 값을 묻습니다. 값을 넣기 전에는 변화 칸이 미리 계산하지 않습니다')).toBeInTheDocument()
    await act(async () => {})
    expect(api.sampleTable).not.toHaveBeenCalled()
    expect(api.sampleSubquery).not.toHaveBeenCalled()
  })

  it('바인드 변수: VARIABLE로 선언하고 블록이 넣은 값을 돌려받아 PRINT로 보여 준다(값은 ?로 넘긴다)', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ ...ok, binds: [8] })
    await connectedWith('VARIABLE total NUMBER\nBEGIN\n  :total := 3 + 5;\nEND;\n/\nPRINT total')
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    await waitFor(() => expect(api.runQuery).toHaveBeenCalledTimes(1))
    expect(api.runQuery).toHaveBeenCalledWith('DECLARE sqlp_b1 NUMBER := ?; BEGIN BEGIN\n  sqlp_b1 := 3 + 5;\nEND; ? := sqlp_b1; END;', [
      { type: 'NUMBER', value: null, out: false },
      { type: 'NUMBER', value: null, out: true },
    ])
    const panel = within(screen.getByRole('region', { name: '결과' }))
    expect(await panel.findByRole('columnheader', { name: 'TOTAL' })).toBeInTheDocument()
    expect(panel.getByRole('cell', { name: '8' })).toBeInTheDocument()
  })

  it('바인드 변수: 선언하지 않은 :이름은 실행할 때 값을 묻는다(SQL Developer처럼), 빈 칸은 NULL', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('SELECT * FROM emp WHERE deptno = :dept AND job = :job')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    const dialog = await screen.findByRole('dialog', { name: '바인드 변수 입력' })
    await userEvent.type(within(dialog).getByLabelText('dept'), '10{Enter}')
    await userEvent.click(within(dialog).getByRole('button', { name: '실행' }))
    await waitFor(() =>
      expect(api.runQuery).toHaveBeenCalledWith('SELECT * FROM emp WHERE deptno = ? AND job = ?', [
        { type: 'VARCHAR2', value: '10', out: false },
        { type: 'VARCHAR2', value: null, out: false },
      ]),
    )
  })

  it('ACCEPT: 안내 글로 값을 묻고(NUMBER는 숫자만), 받은 값은 치환 변수로 쓴다', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith("ACCEPT dept NUMBER PROMPT '부서 번호: '\nSELECT * FROM emp WHERE deptno = &dept;")
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    const dialog = await screen.findByRole('dialog', { name: 'ACCEPT 입력' })
    expect(dialog.textContent).toContain('부서 번호: ')
    await userEvent.keyboard('abc{Enter}')
    expect(within(dialog).getByRole('alert').textContent).toBe('"abc"은(는) 올바른 숫자가 아닙니다')
    await userEvent.clear(within(dialog).getByLabelText('dept'))
    await userEvent.keyboard('20{Enter}')
    await waitFor(() => expect(api.runQuery).toHaveBeenCalledWith('SELECT * FROM emp WHERE deptno = 20'))
    expect(screen.queryByRole('dialog', { name: '치환 변수 입력' })).toBeNull()
  })

  it('바인드 변수: REFCURSOR를 PRINT하면 커서의 행을 표로', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ ...ok, binds: [{ columns: ['N'], rows: [[1], [2]], truncated: false }] })
    await connectedWith('VARIABLE c REFCURSOR\nBEGIN\n  OPEN :c FOR SELECT level AS n FROM dual CONNECT BY level <= 2;\nEND;\n/\nPRINT c')
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    const panel = within(screen.getByRole('region', { name: '결과' }))
    expect(await panel.findByRole('columnheader', { name: 'N' })).toBeInTheDocument()
    expect(panel.getAllByRole('cell').filter((c) => !c.classList.contains('rownum')).map((c) => c.textContent)).toEqual(['1', '2'])
  })

  it('runs only the statement at the cursor', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('SELECT 1 FROM dual;\nSELECT 2 FROM dual;')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    expect(api.runQuery).toHaveBeenCalledTimes(1)
    expect(api.runQuery).toHaveBeenCalledWith('SELECT 2 FROM dual')
  })

  it('runs a PL/SQL block as one statement and keeps END;', async () => {
    vi.mocked(api.runQuery).mockResolvedValue({ ...ok, output: ['hi'] })
    await connectedWith("BEGIN\n  DBMS_OUTPUT.PUT_LINE('hi');\nEND;\n/", 5)
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    expect(api.runQuery).toHaveBeenCalledWith("BEGIN\n  DBMS_OUTPUT.PUT_LINE('hi');\nEND;")
    expect(await screen.findByRole('region', { name: 'DBMS_OUTPUT 출력' })).toHaveTextContent('hi')
  })

  it('turns EXEC into a block and only explains SET SERVEROUTPUT', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('EXEC add_one(1)')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    expect(api.runQuery).toHaveBeenCalledWith('BEGIN add_one(1); END;')
    vi.mocked(api.runQuery).mockClear()
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SET SERVEROUTPUT ON' }, selection: { anchor: 3 }, userEvent: 'input.type' })
    })
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    expect(api.runQuery).not.toHaveBeenCalled()
    expect(await screen.findByText('DBMS_OUTPUT 출력은 항상 보여 주므로 따로 켤 필요가 없습니다')).toBeInTheDocument()
  })

  it('runs the whole script in order and stops at the first error', async () => {
    vi.mocked(api.runQuery)
      .mockResolvedValueOnce(ok)
      .mockRejectedValueOnce(new Error('ORA-00942: table or view does not exist'))
      .mockResolvedValue(ok)
    await connectedWith('CREATE TABLE a (x NUMBER);\nINSERT INTO nope VALUES (1);\nSELECT * FROM a;', 0)
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    const log = await screen.findByRole('list', { name: '스크립트 실행 기록' })
    expect(api.runQuery).toHaveBeenNthCalledWith(1, 'CREATE TABLE a (x NUMBER)')
    expect(api.runQuery).toHaveBeenNthCalledWith(2, 'INSERT INTO nope VALUES (1)')
    expect(api.runQuery).toHaveBeenCalledTimes(2)
    expect(within(log).getAllByRole('listitem')).toHaveLength(2)
    expect(await screen.findByText('3개 중 2번째 문장에서 오류로 멈췄습니다')).toBeInTheDocument()
  })

  it('stops a script when a program does not compile', async () => {
    vi.mocked(api.runQuery)
      .mockResolvedValueOnce({ ...ok, compileErrors: [{ line: 2, position: 3, text: 'PLS-00201', attribute: 'ERROR' }] })
      .mockResolvedValue(ok)
    await connectedWith('CREATE OR REPLACE PROCEDURE p IS\nBEGIN\n  x;\nEND;\n/\nEXEC p', 0)
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    expect(await screen.findByText('2개 중 1번째 문장에서 오류로 멈췄습니다')).toBeInTheDocument()
    expect(api.runQuery).toHaveBeenCalledTimes(1)
  })
})

describe('App confirms statements that cannot be taken back', () => {
  async function connectedWith(doc: string) {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: doc.length }, userEvent: 'input.type' })
    })
  }
  const tools = () => within(screen.getByRole('toolbar', { name: '쿼리 실행' }))
  const ok = { columns: [], rows: [], truncated: false, updateCount: 3, elapsedMs: 1 }

  it('asks before a DELETE without WHERE and does nothing when cancelled', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('DELETE FROM orders')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    const dialog = screen.getByRole('alertdialog', { name: '실행 확인' })
    expect(dialog).toHaveTextContent('DELETE FROM orders: WHERE가 없어 모든 행이 지워집니다')
    expect(within(dialog).getByRole('button', { name: '취소' })).toHaveFocus()
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(api.runQuery).not.toHaveBeenCalled()
    expect(screen.getByText('실행을 취소했습니다')).toBeInTheDocument()
  })

  it('runs it after confirming', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('DELETE FROM orders')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    await userEvent.click(within(screen.getByRole('alertdialog', { name: '실행 확인' })).getByRole('button', { name: '그래도 실행' }))
    expect(api.runQuery).toHaveBeenCalledWith('DELETE FROM orders')
  })

  it('asks once for a script, listing every risky statement, and Escape cancels', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('DROP TABLE a;\nSELECT 1 FROM dual;\nTRUNCATE TABLE b;')
    await userEvent.click(tools().getByRole('button', { name: '스크립트 실행' }))
    const dialog = screen.getByRole('alertdialog', { name: '실행 확인' })
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1줄 DROP TABLE a: 지운 것은 롤백으로 되돌릴 수 없습니다',
      '3줄 TRUNCATE TABLE b: 모든 행이 지워지며 롤백으로 되돌릴 수 없습니다',
    ])
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(api.runQuery).not.toHaveBeenCalled()
  })

  it('does not ask for a DELETE with a condition', async () => {
    vi.mocked(api.runQuery).mockResolvedValue(ok)
    await connectedWith('DELETE FROM orders WHERE order_id = 1')
    await userEvent.click(tools().getByRole('button', { name: '실행' }))
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(api.runQuery).toHaveBeenCalledWith('DELETE FROM orders WHERE order_id = 1')
  })
})

describe('App run without a connection', () => {
  it('tells the user to connect first when Ctrl+Enter is pressed', async () => {
    render(<App />)
    await within(screen.getByRole('banner')).findByText('연결 안 됨')
    // jsdom은 모든 요소 크기가 0이라 클릭 좌표가 경계선의 잡는 영역에 걸린다. 입력창에 직접 초점을 준다.
    act(() => screen.getByRole('textbox', { name: 'SQL 입력창' }).focus())
    await userEvent.keyboard('{Control>}{Enter}{/Control}')
    expect(await screen.findByRole('alert')).toHaveTextContent('먼저 데이터베이스에 연결하세요')
    expect(api.runQuery).not.toHaveBeenCalled()
  })
})

describe('App tables and import', () => {
  it('loads the table list once connected and after a CREATE statement', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'ORDERS', columns: [] }])
    vi.mocked(api.runQuery).mockResolvedValue({ columns: [], rows: [], truncated: false, updateCount: 0, elapsedMs: 1 })
    render(<App />)
    const list = screen.getByRole('region', { name: '테이블' })
    expect(await within(list).findByRole('button', { name: /ORDERS/ })).toBeInTheDocument()
    expect(api.listTables).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: '실행' }))
    await vi.waitFor(() => expect(api.listTables).toHaveBeenCalledTimes(2))
  })

  it('테이블 프로필을 변화 창의 탭으로 열고 닫는다', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }] }])
    vi.mocked(api.profileTable).mockResolvedValue({
      table: 'ORDERS',
      rows: 3,
      elapsedMs: 2,
      committedOnly: false,
      columns: [{ name: 'ORDER_ID', type: 'NUMBER', nulls: 0, distinct: 3, min: 1, max: 3, avg: 2, key: true, error: null }],
    })
    render(<App />)
    const list = screen.getByRole('region', { name: '테이블' })
    await userEvent.click(await within(list).findByRole('button', { name: /ORDERS/ }))
    await userEvent.click(within(list).getByRole('button', { name: '프로필 보기' }))
    const canvas = screen.getByRole('region', { name: '변화' })
    expect(within(canvas).getByRole('tab', { name: '프로필 · ORDERS' })).toHaveAttribute('aria-selected', 'true')
    expect(await within(canvas).findByText('키 후보: ORDER_ID')).toBeInTheDocument()
    await userEvent.click(within(canvas).getByRole('tab', { name: '변화' }))
    expect(within(canvas).queryByRole('region', { name: 'ORDERS 프로필' })).toBeNull()
    await userEvent.click(within(canvas).getByRole('tab', { name: '프로필 · ORDERS' }))
    expect(within(canvas).getByRole('region', { name: 'ORDERS 프로필' })).toBeInTheDocument()
    await userEvent.click(within(canvas).getByRole('button', { name: '프로필 닫기' }))
    expect(within(canvas).queryByRole('tab', { name: '프로필 · ORDERS' })).toBeNull()
  })

  it('opens the import preview when a CSV is dropped', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([])
    vi.mocked(api.previewCsv).mockResolvedValue({
      id: 'x',
      fileName: 'data.csv',
      tableName: 'DATA',
      encoding: 'UTF-8',
      delimiter: ',',
      rowCount: 1,
      columns: [{ sourceName: 'a', name: 'A', type: 'INTEGER', maxLength: 1, scale: 0 }],
      sample: [['1']],
    })
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const file = new File(['a\n1\n'], 'data.csv', { type: 'text/csv' })
    const app = screen.getByTestId('app')
    fireEvent.dragOver(app, { dataTransfer: { files: [file], types: ['Files'] } })
    fireEvent.drop(app, { dataTransfer: { files: [file], types: ['Files'] } })
    expect(await screen.findByLabelText('테이블 이름')).toHaveValue('DATA')
    expect(api.previewCsv).toHaveBeenCalledWith(file)
  })

  it('hides the drop hint when the file is dragged out of the window', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([])
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const app = screen.getByTestId('app')
    const inner = screen.getByRole('region', { name: '결과' })
    fireEvent.dragOver(inner, { dataTransfer: { files: [], types: ['Files'] } })
    expect(screen.getByText('CSV를 놓으면 테이블로 가져옵니다')).toBeInTheDocument()
    fireEvent.dragLeave(inner, { relatedTarget: null })
    expect(screen.queryByText('CSV를 놓으면 테이블로 가져옵니다')).not.toBeInTheDocument()
    void app
  })
})

describe('App JOIN from a relation', () => {
  it('puts the JOIN into the editor at once, even right after typing', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([
      { name: 'ORDERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR' }] },
      { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR' }] },
    ])
    vi.mocked(api.listRelations).mockResolvedValue([
      {
        id: 'ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID',
        from: { table: 'ORDERS', column: 'CUSTOMER_ID' },
        to: { table: 'CUSTOMERS', column: 'CUSTOMER_ID' },
        kind: 'INFERRED',
        matchRate: 0.9,
      },
    ])
    render(<App />)
    const content = screen.getByLabelText('SQL 입력창')
    const view = EditorView.findFromDOM(content)!
    // 사용자가 방금 입력한 것처럼 바꾼다(외부 변경 표시 없음).
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT 1 FROM dual' }, userEvent: 'input.type' })

    await userEvent.click(await screen.findByRole('button', { name: /ORDERS\.CUSTOMER_ID → CUSTOMERS\.CUSTOMER_ID/ }))
    await userEvent.click(screen.getByRole('button', { name: '이 관계로 JOIN 쓰기' }))

    const join = 'SELECT *\nFROM ORDERS o\nLEFT JOIN CUSTOMERS c ON o.CUSTOMER_ID = c.CUSTOMER_ID'
    expect(view.state.doc.toString()).toBe(join)

    vi.mocked(api.runQuery).mockResolvedValue({ columns: [], rows: [], truncated: false, updateCount: 0, elapsedMs: 1 })
    await userEvent.click(within(screen.getByRole('toolbar', { name: '쿼리 실행' })).getByRole('button', { name: '실행' }))
    expect(api.runQuery).toHaveBeenCalledWith(join)
  })
})

describe('App live canvas', () => {
  it('shows the table named after FROM in the change canvas as you type', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }] }])
    vi.mocked(api.listRelations).mockResolvedValue([])
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'ORDERS', columns: ['ORDER_ID'], rows: [[1001], [1002]] })
    render(<App />)
    const canvas = screen.getByRole('region', { name: '변화' })
    // 목록을 받은 뒤에 입력한다.
    await waitFor(() => expect(api.listTables).toHaveBeenCalled())
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT * FROM orders' }, userEvent: 'input.type' })
    const table = await within(canvas).findByRole('table', { name: 'ORDERS 대표 행' })
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3))
    expect(api.sampleTable).toHaveBeenCalledWith('ORDERS')
  })
})

describe('App ON example', () => {
  it('suggests the ON condition from a found relation while it waits', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([
      { name: 'ORDERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR' }] },
      { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR' }] },
    ])
    vi.mocked(api.listRelations).mockResolvedValue([
      {
        id: 'ORDERS.CUSTOMER_ID->CUSTOMERS.CUSTOMER_ID',
        from: { table: 'ORDERS', column: 'CUSTOMER_ID' },
        to: { table: 'CUSTOMERS', column: 'CUSTOMER_ID' },
        kind: 'INFERRED',
        matchRate: 0.9,
      },
    ])
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'ORDERS', columns: ['CUSTOMER_ID'], rows: [] })
    render(<App />)
    await waitFor(() => expect(api.listRelations).toHaveBeenCalled())
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT * FROM orders o LEFT JOIN customers c' }, userEvent: 'input.type' })
    const canvas = screen.getByRole('region', { name: '변화' })
    expect(await within(canvas).findByText('ON o.CUSTOMER_ID = c.CUSTOMER_ID')).toBeInTheDocument()
  })
})

describe('App resizable areas', () => {
  it('has a resize handle between every area, usable from the keyboard', async () => {
    render(<App />)
    for (const name of ['테이블 목록 너비 조절', '관계도 너비 조절', '쿼리 입력창 높이 조절', '결과 높이 조절']) {
      const handle = screen.getByRole('separator', { name })
      expect(handle).toHaveAttribute('tabindex', '0')
      expect(handle).toHaveAttribute('aria-valuenow')
    }
  })
})

describe('App: 큰 테이블을 나눠 계산하기', () => {
  it('전체 계산이 시간을 넘기면 1~1,000행 구간으로 다시 묻고, 구간을 넘길 수 있다', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'BIG', columns: [{ name: 'ID', type: 'NUMBER' }] }])
    vi.mocked(api.listRelations).mockResolvedValue([])
    vi.mocked(api.sampleTable).mockImplementation(async (_t, _f, chunk) => {
      if (chunk === undefined || chunk === null) throw Object.assign(new Error('정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다'), { timeout: true })
      return { table: 'BIG', columns: ['ID'], rows: [[chunk * 1000 + 1]], chunk: { index: chunk ?? 0, size: 1000, total: 3500 } }
    })
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT * FROM big' }, selection: { anchor: 17 }, userEvent: 'input.type' })
    })
    const canvas = within(screen.getByRole('region', { name: '변화' }))
    await waitFor(() => expect(canvas.getByText('1 / 4')).toBeInTheDocument(), { timeout: 3000 })
    expect(api.sampleTable).toHaveBeenCalledWith('BIG', undefined, 0)
    await userEvent.click(canvas.getByRole('button', { name: '다음 구간' }))
    await waitFor(() => expect(canvas.getByText('2 / 4')).toBeInTheDocument(), { timeout: 3000 })
    expect(api.sampleTable).toHaveBeenCalledWith('BIG', undefined, 1)
  })
  it('최종 결과만 시간을 넘겨도 구간으로 나눠 계산하고, 최종 결과도 그 구간으로 묻는다', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'BIG', columns: [{ name: 'ID', type: 'NUMBER' }] }])
    vi.mocked(api.listRelations).mockResolvedValue([])
    vi.mocked(api.sampleTable).mockImplementation(async (_t, _f, chunk) =>
      chunk === undefined || chunk === null
        ? { table: 'BIG', columns: ['ID'], rows: [[1]] }
        : { table: 'BIG', columns: ['ID'], rows: [[chunk * 1000 + 1]], chunk: { index: chunk, size: 1000, total: 3500 } },
    )
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'BIG', columns: ['ID'] }, right: null, keys: [], aggregates: ['COUNT(*)'], totalGroups: 1, groups: [] })
    vi.mocked(api.sampleSubquery).mockImplementation(async (_sql, _w, _r, chunk) => {
      if (!chunk) throw Object.assign(new Error('정해 둔 시간 안에 계산이 끝나지 않아 멈췄습니다'), { timeout: true })
      return { columns: ['N'], rows: [[1000]], total: 1, chunk: { index: chunk.index, size: 1000, total: 3500 } }
    })
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    const sql = 'SELECT COUNT(*) AS n FROM big ORDER BY 1'
    act(() => {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sql }, selection: { anchor: sql.length }, userEvent: 'input.type' })
    })
    const canvas = within(screen.getByRole('region', { name: '변화' }))
    await waitFor(() => expect(canvas.getByText('BIG 1~1,000행 구간으로 계산 · 1행')).toBeInTheDocument(), { timeout: 3000 })
    const at = sql.indexOf('big')
    expect(api.sampleSubquery).toHaveBeenCalledWith(sql, null, undefined, { index: 0, head: { start: at, end: at + 3, alias: false } })
  })

  it('변화 칸은 지금 SQL의 값을 다 받을 때까지 aria-busy="true", 다 받으면 "false"', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'T', columns: [{ name: 'A', type: 'NUMBER' }] }])
    vi.mocked(api.listRelations).mockResolvedValue([])
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'T', columns: ['A'], rows: [[1]] })
    // 묻는 대로 쌓아 두고, 테스트가 정한 때에 모두 답한다(언제 묻는지는 화면이 정한다)
    const waiting: (() => void)[] = []
    vi.mocked(api.sampleSubquery).mockImplementation(
      (sql) => new Promise((r) => waiting.push(() => r({ columns: ['A'], rows: [[1]], total: sql.includes('2') ? 2 : 1 }))),
    )
    const answerAll = () => act(async () => waiting.splice(0).forEach((answer) => answer()))
    render(<App />)
    const region = screen.getByRole('region', { name: '변화' })
    // 연결 전에는 받을 것이 없다
    expect(region).toHaveAttribute('aria-busy', 'false')
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    // 테이블 목록이 와야 변화 칸이 T를 알아보고 값을 묻는다(늦게 오면 묻지 않아 busy가 되지 않는다)
    await within(screen.getByRole('region', { name: '테이블' })).findByRole('button', { name: /^T$/ })
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    const type = (sql: string) =>
      act(() => {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sql }, selection: { anchor: sql.length }, userEvent: 'input.type' })
      })
    type('SELECT a FROM t')
    expect(region).toHaveAttribute('aria-busy', 'true')
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0), { timeout: 3000 })
    expect(region).toHaveAttribute('aria-busy', 'true')
    await answerAll()
    await waitFor(() => expect(region).toHaveAttribute('aria-busy', 'false'))
    // 인라인 뷰처럼 먼저 따로 실행하는 서브쿼리를 기다리는 동안에도 true
    type('SELECT * FROM (SELECT a FROM t WHERE a < 2) v')
    expect(region).toHaveAttribute('aria-busy', 'true')
  })

  it('최종 결과의 "50행까지 보기"를 누르면 50행으로 다시 묻고, 다른 쿼리를 써도 펼친 채 유지', async () => {
    vi.mocked(api.getSession).mockResolvedValue(H2)
    vi.mocked(api.listTables).mockResolvedValue([{ name: 'BIG', columns: [{ name: 'ID', type: 'NUMBER' }] }])
    vi.mocked(api.listRelations).mockResolvedValue([])
    vi.mocked(api.sampleTable).mockResolvedValue({ table: 'BIG', columns: ['ID'], rows: [[1]] })
    vi.mocked(api.sampleGroup).mockResolvedValue({ left: { table: 'BIG', columns: ['ID'] }, right: null, keys: [], aggregates: ['COUNT(*)'], totalGroups: 1, groups: [] })
    vi.mocked(api.sampleSubquery).mockImplementation(async (_sql, _w, rows) => ({
      columns: ['ID'],
      rows: Array.from({ length: rows ?? 6 }, (_, i) => [i + 1]),
      total: 90000,
    }))
    render(<App />)
    await within(screen.getByRole('banner')).findByText('내장 H2 · 오라클식')
    const view = EditorView.findFromDOM(screen.getByLabelText('SQL 입력창'))!
    const type = (sql: string) =>
      act(() => {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sql }, selection: { anchor: sql.length }, userEvent: 'input.type' })
      })
    type('SELECT id FROM big ORDER BY id')
    const canvas = within(screen.getByRole('region', { name: '변화' }))
    await waitFor(() => expect(canvas.getByText('전체 90,000행 중 앞의 6행')).toBeInTheDocument(), { timeout: 3000 })
    await userEvent.click(canvas.getByRole('button', { name: '50행까지 보기' }))
    await waitFor(() => expect(canvas.getByText('전체 90,000행 중 앞의 50행')).toBeInTheDocument(), { timeout: 3000 })
    expect(api.sampleSubquery).toHaveBeenLastCalledWith('SELECT id FROM big ORDER BY id', null, 50)
    type('SELECT id FROM big ORDER BY id DESC')
    await waitFor(() => expect(api.sampleSubquery).toHaveBeenLastCalledWith('SELECT id FROM big ORDER BY id DESC', null, 50), { timeout: 3000 })
    await userEvent.click(canvas.getByRole('button', { name: '6행만 보기' }))
    await waitFor(() => expect(canvas.getByText('전체 90,000행 중 앞의 6행')).toBeInTheDocument(), { timeout: 3000 })
  })
})
