import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify({ connected: false }), { status: 200 })),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('App layout', () => {
  it('renders every panel of the main screen', () => {
    render(<App />)
    for (const name of ['SQL 입력', '변화', '결과', '테이블', '관계도']) {
      expect(screen.getByRole('region', { name })).toBeInTheDocument()
    }
  })
})
