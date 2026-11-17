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

async function call<T>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<T> {
  let response: Response
  try {
    const isForm = body instanceof FormData
    response = await fetch(path, {
      method,
      headers: body === undefined || isForm ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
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

export type TableInfo = { name: string; columns: { name: string; type: string }[] }

export type ColumnType = 'INTEGER' | 'DECIMAL' | 'DATE' | 'TIMESTAMP' | 'TEXT'

export type ImportPreview = {
  id: string
  fileName: string
  tableName: string
  encoding: string
  delimiter: string
  rowCount: number
  columns: { sourceName: string; name: string; type: ColumnType; maxLength: number; scale: number }[]
  sample: (string | null)[][]
}

export type ImportRequest = { tableName: string; columns: { name: string; type: ColumnType }[] }
export type ImportResult = { tableName: string; rowCount: number }

export const listTables = () => call<TableInfo[]>('/api/tables', 'GET')
export const previewCsv = (file: File) => {
  const form = new FormData()
  form.append('file', file)
  return call<ImportPreview>('/api/import/preview', 'POST', form)
}
export const importCsv = (id: string, request: ImportRequest) =>
  call<ImportResult>(`/api/import/${encodeURIComponent(id)}`, 'POST', request)
export const cancelImport = async (id: string): Promise<void> => {
  await call(`/api/import/${encodeURIComponent(id)}`, 'DELETE')
}

export type Endpoint = { table: string; column: string }
export type RelationKind = 'DECLARED' | 'INFERRED' | 'MANUAL'
export type Relation = { id: string; from: Endpoint; to: Endpoint; kind: RelationKind; matchRate: number | null }

export const listRelations = () => call<Relation[]>('/api/relations', 'GET')
export const addRelation = (from: Endpoint, to: Endpoint) => call<Relation>('/api/relations', 'POST', { from, to })
export const removeRelation = async (id: string): Promise<void> => {
  await call(`/api/relations/${encodeURIComponent(id)}`, 'DELETE')
}

/** 캔버스용 대표 행(최대 5행). keep: WHERE를 함께 보냈을 때 행마다 DB가 판정한 통과 여부. */
/** keep: WHERE 판정(있을 때), rank: ORDER BY 순위(0부터, 같은 값은 같은 순위, 모르면 null) */
export type TableSample = {
  table: string
  columns: string[]
  rows: CellValue[][]
  keep?: boolean[] | null
  rank?: (number | null)[] | null
}

/** ORDER BY 항목 하나. dir·nulls를 비우면 DB 기본값 */
export type OrderItem = { expr: string; dir: 'ASC' | 'DESC' | null; nulls: 'FIRST' | 'LAST' | null }

/** WHERE 판정이나 ORDER BY 순위를 함께 물을 때. alias는 조건에서 테이블을 부르는 이름(쓴 그대로). */
export type SampleFilter = { where?: string; alias: string | null; orderBy?: OrderItem[] }

export type JoinSampleRequest = {
  left: string
  right: string
  leftColumn: string
  rightColumn: string
  where?: string
  leftAlias?: string | null
  rightAlias?: string | null
  orderBy?: OrderItem[]
}

/** 짝 있는 행(실제 INNER JOIN 결과)과 양쪽의 짝 없는 행. keep 값은 WHERE를 보냈을 때만 있다. */
export type JoinSample = {
  left: { table: string; columns: string[] }
  right: { table: string; columns: string[] }
  matched: { left: CellValue[]; right: CellValue[]; keep?: boolean | null; rank?: number | null }[]
  leftOnly: CellValue[][]
  rightOnly: CellValue[][]
  leftOnlyKeep?: boolean[] | null
  rightOnlyKeep?: boolean[] | null
  leftOnlyRank?: (number | null)[] | null
  rightOnlyRank?: (number | null)[] | null
}

export const sampleTable = (table: string, filter?: SampleFilter) =>
  call<TableSample>('/api/sample/table', 'POST', filter ? { table, ...filter } : { table })
export const sampleJoin = (request: JoinSampleRequest) => call<JoinSample>('/api/sample/join', 'POST', request)
