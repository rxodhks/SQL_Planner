import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { QueryResult } from '../api'
import ResultGrid from './ResultGrid'

const select = (over: Partial<QueryResult> = {}): QueryResult => ({
  columns: ['ID', 'NAME'],
  rows: [
    [1, 'a'],
    [2, null],
    [3, ''],
  ],
  truncated: false,
  updateCount: null,
  elapsedMs: 40,
  ...over,
})

describe('ResultGrid', () => {
  it('invites the user to run a query when idle', () => {
    render(<ResultGrid state={{ kind: 'idle' }} />)
    expect(screen.getByText('쿼리를 실행하면 결과가 여기에 표시됩니다')).toBeInTheDocument()
  })

  it('shows progress while running', () => {
    render(<ResultGrid state={{ kind: 'running' }} />)
    expect(screen.getByText('실행 중…')).toBeInTheDocument()
  })

  it('shows the database error as an alert', () => {
    render(<ResultGrid state={{ kind: 'error', message: 'ORA-00942: table or view does not exist' }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('ORA-00942: table or view does not exist')
  })

  it('renders rows with numbers, NULL marked and empty strings left blank', () => {
    render(<ResultGrid state={{ kind: 'done', result: select() }} />)
    const table = screen.getByRole('table')
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['#', 'ID', 'NAME'])
    const rows = within(table).getAllByRole('row').slice(1)
    expect(within(rows[0]).getAllByRole('cell').map((c) => c.textContent)).toEqual(['1', '1', 'a'])
    const nullCell = within(rows[1]).getAllByRole('cell')[2]
    expect(nullCell).toHaveTextContent('NULL')
    expect(nullCell).toHaveClass('null')
    const emptyCell = within(rows[2]).getAllByRole('cell')[2]
    expect(emptyCell).toHaveTextContent('')
    expect(emptyCell).not.toHaveClass('null')
    expect(screen.getByText('3행 · 0.04초')).toBeInTheDocument()
  })

  it('says when only the first 1,000 rows are shown', () => {
    render(<ResultGrid state={{ kind: 'done', result: select({ truncated: true }) }} />)
    expect(screen.getByText('처음 1,000행만 표시합니다')).toBeInTheDocument()
  })

  it('reports changed rows instead of a table', () => {
    render(<ResultGrid state={{ kind: 'done', result: select({ columns: [], rows: [], updateCount: 2 }) }} />)
    expect(screen.getByText('2행이 변경되었습니다')).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('reports a statement with no affected rows as executed', () => {
    render(<ResultGrid state={{ kind: 'done', result: select({ columns: [], rows: [], updateCount: 0 }) }} />)
    expect(screen.getByText('실행되었습니다')).toBeInTheDocument()
  })

  it('keeps the header when a query returns no rows', () => {
    render(<ResultGrid state={{ kind: 'done', result: select({ rows: [] }) }} />)
    expect(screen.getAllByRole('columnheader')).toHaveLength(3)
    expect(screen.getByText('결과가 없습니다')).toBeInTheDocument()
  })
})

describe('ResultGrid PL/SQL', () => {
  const exec = (over: Partial<QueryResult> = {}): QueryResult => ({ ...select(), columns: [], rows: [], updateCount: 0, ...over })

  it('shows what DBMS_OUTPUT printed under the result', () => {
    render(<ResultGrid state={{ kind: 'done', result: exec({ output: ['안녕하세요', '', '합계: 3'] }) }} />)
    const out = screen.getByRole('region', { name: 'DBMS_OUTPUT 출력' })
    expect(out).toHaveTextContent('안녕하세요')
    expect(out.querySelector('pre')?.textContent).toBe('안녕하세요\n\n합계: 3')
  })

  it('shows no output box when nothing was printed', () => {
    render(<ResultGrid state={{ kind: 'done', result: exec({ output: [] }) }} />)
    expect(screen.queryByRole('region', { name: 'DBMS_OUTPUT 출력' })).not.toBeInTheDocument()
  })

  it('keeps the output printed before an error', () => {
    render(<ResultGrid state={{ kind: 'error', message: 'ORA-01476: divisor is equal to zero', output: ['1단계 끝'] }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('ORA-01476')
    expect(screen.getByRole('region', { name: 'DBMS_OUTPUT 출력' })).toHaveTextContent('1단계 끝')
  })

  it('lists compile errors with the editor line, and jumps there when clicked', async () => {
    const jumps: [number, number][] = []
    render(
      <ResultGrid
        state={{
          kind: 'done',
          result: exec({ compileErrors: [{ line: 3, position: 3, text: "PLS-00201: identifier 'X' must be declared", attribute: 'ERROR' }] }),
          sourceLine: 10,
        }}
        onJump={(line, col) => jumps.push([line, col])}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('컴파일 오류 1개: 프로그램은 만들어졌지만 쓸 수 없는 상태입니다')
    await userEvent.click(screen.getByRole('button', { name: /12줄 3칸.*PLS-00201/ }))
    expect(jumps).toEqual([[12, 3]])
  })

  it('says a program compiled cleanly', () => {
    render(<ResultGrid state={{ kind: 'done', result: exec({ compileErrors: [] }), sourceLine: 1 }} />)
    expect(screen.getByText('컴파일되었습니다')).toBeInTheDocument()
  })

  it('shows SQL*Plus notes', () => {
    render(<ResultGrid state={{ kind: 'note', note: 'DBMS_OUTPUT 출력은 항상 보여 주므로 따로 켤 필요가 없습니다' }} />)
    expect(screen.getByText('DBMS_OUTPUT 출력은 항상 보여 주므로 따로 켤 필요가 없습니다')).toBeInTheDocument()
  })

  it('logs each statement of a script and shows the last query result', () => {
    render(
      <ResultGrid
        state={{
          kind: 'script',
          running: false,
          total: 4,
          steps: [
            { line: 1, text: 'SET SERVEROUTPUT ON', outcome: { kind: 'note', note: '켤 필요가 없습니다' } },
            { line: 2, text: 'BEGIN DBMS_OUTPUT.PUT_LINE(1); END;', outcome: { kind: 'done', result: exec({ output: ['1'] }) } },
            { line: 5, text: 'SELECT * FROM t', outcome: { kind: 'done', result: select() } },
            { line: 7, text: 'INSERT INTO nope VALUES (1)', outcome: { kind: 'error', message: 'ORA-00942: table or view does not exist' } },
          ],
        }}
      />,
    )
    const log = screen.getByRole('list', { name: '스크립트 실행 기록' })
    const items = within(log).getAllByRole('listitem')
    expect(items).toHaveLength(4)
    expect(items[2]).toHaveTextContent('5줄')
    expect(items[2]).toHaveTextContent('3행')
    expect(items[3]).toHaveTextContent('ORA-00942')
    expect(screen.getByText('4개 중 4번째 문장에서 오류로 멈췄습니다')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'DBMS_OUTPUT 출력' })).toHaveTextContent('1')
    expect(screen.getByRole('cell', { name: 'a' })).toBeInTheDocument()
    expect(screen.getByText('5줄 결과')).toBeInTheDocument()
  })
})
