import { render, screen, within } from '@testing-library/react'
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
