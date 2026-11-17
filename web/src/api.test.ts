import { afterEach, describe, expect, it, vi } from 'vitest'
import { connect, getSession, runQuery, sampleJoin, sampleTable } from './api'

function mockFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl)
  vi.stubGlobal('fetch', fn)
  return fn
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

afterEach(() => vi.unstubAllGlobals())

describe('api', () => {
  it('runQuery posts the sql to /api/query and returns the result', async () => {
    const result = { columns: ['1'], rows: [[1]], truncated: false, updateCount: null, elapsedMs: 3 }
    const fetchFn = mockFetch(async () => json(200, result))
    await expect(runQuery('SELECT 1 FROM dual')).resolves.toEqual(result)
    const [url, init] = fetchFn.mock.calls[0]
    expect(url).toBe('/api/query')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ sql: 'SELECT 1 FROM dual' })
  })

  it('throws the server error message on a 400', async () => {
    mockFetch(async () => json(400, { error: 'ORA-00942: table or view does not exist' }))
    await expect(runQuery('SELECT * FROM x')).rejects.toThrow('ORA-00942: table or view does not exist')
  })

  it('explains when the server cannot be reached', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(getSession()).rejects.toThrow('서버에 연결할 수 없습니다. 서버가 실행 중인지 확인하세요')
  })

  it('treats an empty 5xx from the dev proxy as the server being down', async () => {
    mockFetch(async () => new Response('', { status: 502 }))
    await expect(getSession()).rejects.toThrow('서버에 연결할 수 없습니다. 서버가 실행 중인지 확인하세요')
  })

  it('connect sends connection info and returns the session', async () => {
    const fetchFn = mockFetch(async () => json(200, { connected: true, engine: 'ORACLE', label: 'u@h:1521/XE' }))
    const info = { engine: 'ORACLE' as const, host: 'h', port: 1521, serviceName: 'XE', username: 'u', password: 'p' }
    await expect(connect(info)).resolves.toEqual({ connected: true, engine: 'ORACLE', label: 'u@h:1521/XE' })
    expect(fetchFn.mock.calls[0][0]).toBe('/api/session/connect')
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body))).toEqual(info)
  })

  it('sampleTable and sampleJoin post names to the sample API', async () => {
    const fetchFn = mockFetch(async () => json(200, {}))
    await sampleTable('ORDERS')
    await sampleJoin({ left: 'ORDERS', right: 'CUSTOMERS', leftColumn: 'CUSTOMER_ID', rightColumn: 'CUSTOMER_ID' })
    expect(fetchFn.mock.calls[0][0]).toBe('/api/sample/table')
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body))).toEqual({ table: 'ORDERS' })
    expect(fetchFn.mock.calls[1][0]).toBe('/api/sample/join')
    expect(JSON.parse(String(fetchFn.mock.calls[1][1]?.body))).toEqual({
      left: 'ORDERS',
      right: 'CUSTOMERS',
      leftColumn: 'CUSTOMER_ID',
      rightColumn: 'CUSTOMER_ID',
    })
  })
})
