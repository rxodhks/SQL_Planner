import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import SqlEditor, { sqlToRun } from './SqlEditor'

describe('sqlToRun', () => {
  it('runs the whole document when nothing is selected', () => {
    expect(sqlToRun('a b', 0, 0)).toBe('a b')
  })

  it('runs only the selected text', () => {
    expect(sqlToRun('SELECT 1; SELECT 2', 10, 18)).toBe('SELECT 2')
  })

  it('accepts a selection made backwards', () => {
    expect(sqlToRun('SELECT 1; SELECT 2', 18, 10)).toBe('SELECT 2')
  })
})

describe('SqlEditor', () => {
  it('shows the given SQL in an editable code area', () => {
    render(<SqlEditor value="SELECT 1 FROM dual" onChange={() => {}} onRun={() => {}} />)
    expect(screen.getByRole('textbox', { name: 'SQL 입력창' })).toHaveTextContent('SELECT 1 FROM dual')
  })
})
