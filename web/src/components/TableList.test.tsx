import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import TableList from './TableList'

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
})
