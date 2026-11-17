export type EngineKind = 'H2' | 'DUCKDB' | 'ORACLE'

export type ConnectRequest =
  | { engine: 'H2' | 'DUCKDB' }
  | { engine: 'ORACLE'; host: string; port: number; serviceName: string; username: string; password: string }

export type SessionState = { connected: boolean; engine?: string; engineLabel?: string; label?: string }

export type CellValue = string | number | boolean | null

export type QueryResult = {
  columns: string[]
  rows: CellValue[][]
  truncated: boolean
  updateCount: number | null
  elapsedMs: number
}

const SERVER_UNREACHABLE = '서버에 연결할 수 없습니다. 서버가 실행 중인지 확인하세요'

async function call<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new Error(SERVER_UNREACHABLE)
  }
  const text = await response.text()
  let data: unknown = undefined
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    data = undefined
  }
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : response.status >= 500 && data === undefined
          ? SERVER_UNREACHABLE
          : `요청이 실패했습니다 (${response.status})`
    throw new Error(message)
  }
  return data as T
}

export const connect = (info: ConnectRequest) => call<SessionState>('/api/session/connect', 'POST', info)
export const disconnect = () => call<SessionState>('/api/session/disconnect', 'POST')
export const getSession = () => call<SessionState>('/api/session', 'GET')
export const commit = async (): Promise<void> => {
  await call('/api/session/commit', 'POST')
}
export const rollback = async (): Promise<void> => {
  await call('/api/session/rollback', 'POST')
}
export const runQuery = (sql: string) => call<QueryResult>('/api/query', 'POST', { sql })
