import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import TableList from './TableList'
import { connectedGroups } from '../graph'

const tables = [
  { name: 'CUSTOMERS', columns: [{ name: 'CUSTOMER_ID', type: 'VARCHAR2(10)' }, { name: 'NAME', type: 'VARCHAR2(50)' }] },
  { name: 'ORDERS', columns: [{ name: 'ORDER_ID', type: 'NUMBER' }] },
]

describe('TableList', () => {
  it('lists tables and expands one to show its columns', async () => {
    render(<TableList tables={tables} onFile={() => {}} />)
    expect(screen.getByText('2개')).toBeInTheDocument()
    const customers = screen.getByRole('button', { name: /CUSTOMERS/ })
    expect(customers).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('CUSTOMER_ID')).not.toBeInTheDocument()
    await userEvent.click(customers)
    expect(customers).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('CUSTOMER_ID')).toBeInTheDocument()
    expect(screen.getByText('VARCHAR2(10)')).toBeInTheDocument()
  })

  it('펼친 테이블에서 프로필을 열 수 있다', async () => {
    const onProfile = vi.fn()
    render(<TableList tables={tables} onFile={() => {}} onProfile={onProfile} />)
    expect(screen.queryByRole('button', { name: '프로필 보기' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /ORDERS/ }))
    await userEvent.click(screen.getByRole('button', { name: '프로필 보기' }))
    expect(onProfile).toHaveBeenCalledWith('ORDERS')
  })

  it('explains how to add tables when empty', () => {
    render(<TableList tables={[]} onFile={() => {}} />)
    expect(screen.getByText('테이블이 없습니다. CSV를 끌어다 놓거나 CREATE TABLE로 만드세요')).toBeInTheDocument()
  })

  it('shows a loading error', () => {
    render(<TableList tables={null} error="먼저 데이터베이스에 연결하세요" onFile={() => {}} />)
    expect(screen.getByText('먼저 데이터베이스에 연결하세요')).toBeInTheDocument()
  })

  it('passes a chosen CSV file to onFile', async () => {
    const onFile = vi.fn()
    render(<TableList tables={[]} onFile={onFile} />)
    const file = new File(['a,b\n1,2\n'], 'data.csv', { type: 'text/csv' })
    await userEvent.upload(screen.getByLabelText('CSV 파일 선택'), file)
    expect(onFile).toHaveBeenCalledWith(file)
  })

  it('lists connected groups first and the rest under 연결 없음', () => {
    const many = ['A', 'B', 'C', 'D'].map((name) => ({ name, columns: [] }))
    const groups = connectedGroups(['A', 'B', 'C', 'D'], [
      { id: 'A.x->B.y', from: { table: 'A', column: 'x' }, to: { table: 'B', column: 'y' }, kind: 'INFERRED', matchRate: 1 },
    ])
    render(<TableList tables={many} groups={groups} onFile={() => {}} />)
    expect(screen.getByText('연결된 묶음 · 2')).toBeInTheDocument()
    expect(screen.getByText('연결 없음 · 2')).toBeInTheDocument()
    const names = screen.getAllByRole('button', { name: /^[ABCD]$/ }).map((b) => b.textContent)
    expect(names).toEqual(['A', 'B', 'C', 'D'])
  })

  it('selecting a table reports it and marks its group', async () => {
    const many = ['A', 'B', 'C'].map((name) => ({ name, columns: [] }))
    const groups = connectedGroups(['A', 'B', 'C'], [
      { id: 'A.x->B.y', from: { table: 'A', column: 'x' }, to: { table: 'B', column: 'y' }, kind: 'INFERRED', matchRate: 1 },
    ])
    const onSelect = vi.fn()
    const { rerender } = render(<TableList tables={many} groups={groups} onFile={() => {}} onSelect={onSelect} />)
    await userEvent.click(screen.getByRole('button', { name: 'A' }))
    expect(onSelect).toHaveBeenCalledWith('A')
    rerender(<TableList tables={many} groups={groups} selected="A" onFile={() => {}} onSelect={onSelect} />)
    expect(screen.getByRole('button', { name: 'A' })).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('button', { name: 'B' }).className).toContain('linked')
    expect(screen.getByRole('button', { name: 'C' }).className).not.toContain('linked')
  })
})
