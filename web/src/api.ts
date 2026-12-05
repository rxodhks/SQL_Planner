export type EngineKind = 'H2' | 'DUCKDB' | 'ORACLE'

export type ConnectRequest =
  | { engine: 'H2' | 'DUCKDB' }
  | { engine: 'ORACLE'; host: string; port: number; serviceName: string; username: string; password: string }

export type SessionState = {
  connected: boolean
  engine?: string
  engineLabel?: string
  label?: string
  /** 변화 칸이 지금 커밋된 데이터만 보는지(DuckDB에서 커밋하지 않은 변경이 있을 때) */
  canvasCommittedOnly?: boolean
}

export type CellValue = string | number | boolean | null

/** 오라클 컴파일 오류 한 줄. line·position은 프로그램 소스 기준(1번 줄 = PROCEDURE 등을 쓴 줄). */
export type CompileError = { line: number; position: number; text: string; attribute: string }

export type QueryResult = {
  columns: string[]
  rows: CellValue[][]
  truncated: boolean
  updateCount: number | null
  elapsedMs: number
  /** DBMS_OUTPUT으로 출력한 줄(지원하지 않는 엔진은 null) */
  output?: string[] | null
  /** 프로그램을 만든 문장이면 컴파일 오류(없으면 빈 목록), 아니면 null */
  compileErrors?: CompileError[] | null
  /** 1,000행이 넘는 읽기 전용 조회면 다음 페이지·전체 행 수를 물을 때 쓰는 번호 */
  pageId?: string | null
  /** out으로 넘긴 바인드 자리의 값(넘긴 순서대로). REFCURSOR는 {columns, rows, truncated} */
  binds?: unknown[] | null
  /** 이 문장을 실행한 뒤 변화 칸이 커밋된 데이터만 보는지(DuckDB에서 커밋하지 않은 변경이 있을 때) */
  canvasCommittedOnly?: boolean
}

/** 큰 결과의 한 페이지(0부터). hasMore: 뒤에 행이 더 있는지 */
export type QueryPage = { columns: string[]; rows: CellValue[][]; page: number; hasMore: boolean }

/** 서버가 알려 준 오류. output은 오류 전까지 DBMS_OUTPUT으로 출력한 줄. */
export class ApiError extends Error {
  output: string[] | null
  /** 정해 둔 시간 안에 계산이 끝나지 않아 DB가 멈췄는지(그러면 데이터를 나눠 다시 계산한다) */
  timeout: boolean
  constructor(message: string, output: string[] | null = null, timeout = false) {
    super(message)
    this.output = output
    this.timeout = timeout
  }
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
    const output =
      data && typeof data === 'object' && 'output' in data && Array.isArray(data.output) ? (data.output as string[]) : null
    const timeout = !!data && typeof data === 'object' && 'timeout' in data && data.timeout === true
    throw new ApiError(message, output, timeout)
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
/** 바인드 값(?자리에 순서대로). out이면 실행한 뒤 값을 돌려받는다(PL/SQL) */
export type BindParam = { type: string; value: unknown; out: boolean }
export const runQuery = (sql: string, params?: BindParam[]) => call<QueryResult>('/api/query', 'POST', params ? { sql, params } : { sql })
export const queryPage = (id: string, page: number) => call<QueryPage>('/api/query/page', 'POST', { id, page })
export const queryCount = (id: string) => call<{ total: number }>('/api/query/count', 'POST', { id })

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
/** 데이터를 나눠 계산할 때의 구간: index번째(0부터), size행씩, total은 첫 테이블 전체 행 수(세지 못했으면 null) */
export type ChunkInfo = { index: number; size: number; total: number | null }

export type TableSample = {
  table: string
  columns: string[]
  rows: CellValue[][]
  keep?: boolean[] | null
  rank?: (number | null)[] | null
  /** SELECT 식을 함께 보냈을 때 행마다 DB가 계산한 값(식 순서대로) */
  values?: CellValue[][] | null
  /** 데이터를 나눠 계산하는 중이면 지금 구간(rows는 구간의 모든 행). total은 첫 테이블 전체 행 수(못 셌으면 null) */
  chunk?: ChunkInfo | null
}

/** ORDER BY 항목 하나. dir·nulls를 비우면 DB 기본값 */
export type OrderItem = { expr: string; dir: 'ASC' | 'DESC' | null; nulls: 'FIRST' | 'LAST' | null }

/** WHERE 판정이나 ORDER BY 순위를 함께 물을 때. alias는 조건에서 테이블을 부르는 이름(쓴 그대로). */
/** subquery: 테이블 대신 인라인 뷰(FROM 속 서브쿼리)에서 고를 때 그 서브쿼리 */
export type SampleFilter = { where?: string; alias: string | null; orderBy?: OrderItem[]; select?: string[]; subquery?: string; with?: string }

/** FROM에 이미 이은 테이블 하나(셋 이상 이을 때 가운데 것들). kind가 CROSS면 on이 없다. */
export type FromItem = {
  table: string
  subquery?: string
  alias: string | null
  kind: 'INNER' | 'LEFT' | 'RIGHT' | 'FULL' | 'CROSS'
  on?: string
}

/**
 * 조인을 묻는 것. 왼쪽은 left(인라인 뷰면 leftSubquery)와 이미 이은 prior, 오른쪽은 이번에 잇는 right.
 * on은 짝 조건(쓴 그대로, 테이블은 별칭으로 부른다), cross면 조건 없이 모든 조합.
 */
export type JoinSampleRequest = {
  /** 앞의 WITH 절. 서버가 모든 조회 앞에 붙인다. */
  with?: string
  left: string
  leftSubquery?: string
  leftAlias?: string | null
  prior?: FromItem[]
  right: string
  rightSubquery?: string
  rightAlias?: string | null
  on?: string
  cross?: boolean
  where?: string
  orderBy?: OrderItem[]
  select?: string[]
}

/** 짝 있는 행(실제 INNER JOIN 결과)과 양쪽의 짝 없는 행. keep 값은 WHERE를 보냈을 때만 있다. */
export type JoinSample = {
  left: { table: string; columns: string[] }
  right: { table: string; columns: string[] }
  matched: { left: CellValue[]; right: CellValue[]; keep?: boolean | null; rank?: number | null; values?: CellValue[] | null }[]
  leftOnly: CellValue[][]
  rightOnly: CellValue[][]
  leftOnlyKeep?: boolean[] | null
  rightOnlyKeep?: boolean[] | null
  leftOnlyRank?: (number | null)[] | null
  rightOnlyRank?: (number | null)[] | null
  leftOnlyValues?: CellValue[][] | null
  rightOnlyValues?: CellValue[][] | null
}

/** chunk: 데이터를 나눠 계산할 때 첫 테이블의 몇 번째 1,000행 구간인지 */
const chunked = (path: string, chunk?: number | null) => (chunk === undefined || chunk === null ? path : `${path}?chunk=${chunk}`)
export const sampleTable = (table: string, filter?: SampleFilter, chunk?: number | null) =>
  call<TableSample>(chunked('/api/sample/table', chunk), 'POST', filter ? { table, ...filter } : { table })
export const sampleJoin = (request: JoinSampleRequest, chunk?: number | null) => call<JoinSample>(chunked('/api/sample/join', chunk), 'POST', request)

/** GROUP BY로 묻는 것. 조인이 있으면 right·컬럼·joinKind까지. */
export type GroupSampleRequest = {
  with?: string
  left: string
  leftSubquery?: string
  leftAlias?: string | null
  prior?: FromItem[]
  right?: string
  rightSubquery?: string
  on?: string
  cross?: boolean
  joinKind?: 'INNER' | 'LEFT' | 'RIGHT' | 'FULL'
  rightAlias?: string | null
  where?: string
  groupBy: string[]
  aggregates: string[]
  having?: string
  orderBy?: OrderItem[]
  /** ROLLUP·CUBE·GROUPING SETS를 펼친 묶음들(groupBy의 위치 번호) */
  groupingSets?: number[][]
  /** 그룹으로 접은 행에서 계산할 분석 함수 */
  windows?: string[]
  /** SELECT DISTINCT의 항목: 그룹 결과에서 이 값이 같은 그룹은 한 번만 남는다 */
  distinctOn?: string[]
  /** 그룹으로 접은 뒤의 행 개수 제한 */
  limit?: { count: number | null; offset: number; percent?: boolean; ties?: boolean }
}

/**
 * 그룹 하나. values는 집계 값(전체 데이터 기준), size는 그룹의 행 수,
 * keep은 HAVING 판정(없으면 null), members는 그 그룹의 대표 행(왼쪽 열 다음 오른쪽 열).
 */
export type GroupRow = {
  keys: CellValue[]
  values: CellValue[]
  size: number
  keep: boolean | null
  members: CellValue[][]
  /** ROLLUP·CUBE·GROUPING SETS: 기준마다 소계로 합쳤는지 */
  rolled?: boolean[] | null
  /** 그룹으로 접은 행에서 계산한 분석 함수 값 */
  windowValues?: CellValue[] | null
  /** DISTINCT로 앞 그룹과 결과가 같아 빠지는지 */
  duplicate?: boolean | null
  /** 행 개수 제한으로 잘리는지 */
  cut?: boolean | null
}

export type GroupSample = {
  left: { table: string; columns: string[] }
  right: { table: string; columns: string[] } | null
  keys: string[]
  aggregates: string[]
  totalGroups: number
  groups: GroupRow[]
  /** HAVING·DISTINCT를 거친 그룹 수(둘 다 없고 제한도 없으면 null) */
  survivors?: number | null
  /** 행 개수 제한까지 거친 최종 행 수(WITH TIES는 null) */
  finalGroups?: number | null
}

export const sampleGroup = (request: GroupSampleRequest, chunk?: number | null) =>
  call<GroupSample>(chunked('/api/sample/group', chunk), 'POST', request)

/** 데이터 변경 미리보기로 묻는 것. INSERT는 values 또는 select. */
export type DmlPreviewRequest = {
  kind: 'INSERT' | 'UPDATE' | 'DELETE'
  table: string
  alias?: string | null
  where?: string
  sets?: { column: string; expr: string }[]
  columns?: string[]
  values?: string[][]
  select?: string
  /** 쓴 문장 그대로: 있으면 DB가 실행하지 않고 해석만 해 본다(틀렸으면 그 DB 오류) */
  sql?: string
}

/**
 * before: 지금 행(DELETE·UPDATE), after: 바뀐 뒤 행(UPDATE는 before와 같은 순서, INSERT는 새 행).
 * changed: UPDATE가 바꾸는 컬럼, omitted: INSERT에서 값을 주지 않은 컬럼(기본값).
 * total: 바뀌는 전체 행 수, whole: 조건 없이 모든 행에 적용되는지.
 */
export type DmlPreview = {
  kind: string
  table: string
  columns: string[]
  before: CellValue[][]
  after: CellValue[][]
  changed: string[]
  omitted: string[]
  total: number
  whole: boolean
  /** 실행하면 DB가 거절할 이유(키가 겹침, NOT NULL에 NULL, 숫자 자리에 글자) */
  problems?: string[]
}

export const previewDml = (request: DmlPreviewRequest) => call<DmlPreview>('/api/preview/dml', 'POST', request)
/** 결과가 0행일 때 묻는 것: FROM 첫 테이블, 이은 테이블들, WHERE를 AND로 나눈 조건들 */
export type DiagnoseRequest = {
  with?: string
  table: string
  subquery?: string
  alias: string | null
  joins: FromItem[]
  conditions: string[]
}
export type ValueCount = { value: CellValue; rows: number }
/**
 * steps: 첫 테이블, JOIN마다 여기까지 이은 행 수. conditions: 조건을 하나씩 더했을 때(after)와 하나만 걸었을 때(alone)의 행 수.
 * hint: 처음 0이 된 조건이 "컬럼 = 값"이면 대소문자·공백만 다른 실제 값(near)과 자주 나오는 값(common).
 */
export type Diagnosis = {
  steps: { label: string; rows: number }[]
  conditions: { text: string; after: number; alone: number }[]
  hint: { condition: number; column: string; value: string; near: ValueCount[]; common: ValueCount[] } | null
}
/**
 * DB가 실제로 실행한 계획의 한 단계. 이름과 값은 DB가 준 그대로다.
 * predicates: 조건 등 DB가 붙인 설명. values: Plan.columns의 이름마다 DB가 준 값(없으면 null).
 */
export type PlanNode = {
  id: number
  parent: number | null
  depth: number
  operation: string
  object: string | null
  predicates: string[]
  values: Record<string, CellValue>
}
/**
 * 문장을 실제로 실행해 DB가 쓴 실행 계획. source: 계획을 얻은 DB 명령. columns: 값의 이름(DB가 쓰는 이름).
 * nodes: 나무를 펼친 순서(표로 주지 않는 DB는 비어 있고 text만). text: DB가 준 원문.
 * rolledBack: 데이터를 바꾸는 문장이라 실행한 뒤 되돌렸는지. notes: 덧붙일 사실.
 */
export type Plan = { source: string; columns: string[]; nodes: PlanNode[]; text: string; rolledBack: boolean; notes: string[] }
export const explainSql = (sql: string) => call<Plan>('/api/explain', 'POST', { sql })

export const diagnoseEmpty = (request: DiagnoseRequest) => call<Diagnosis>('/api/diagnose/empty', 'POST', request)

/**
 * 행 추적: 결과의 한 행이 어느 테이블의 어느 행에서 왔는지 DB에 묻는다.
 * columns는 결과를 알아보는 컬럼의 식(GROUP BY면 그 기준만), order는 결과와 같은 순서로 앞쪽을 읽으려고 쓴다.
 */
export type TraceRequest = {
  with?: string
  table: string
  subquery?: string
  alias: string | null
  joins: FromItem[]
  where: string | null
  columns: string[]
  order: string | null
}
/** 한 줄 = [결과 컬럼 keys개, 첫 테이블의 컬럼들, 둘째 테이블의 컬럼들, …] */
export type Trace = {
  keys: number
  parts: { name: string; call: string; columns: string[] }[]
  rows: CellValue[][]
  truncated: boolean
}
export const traceRow = (request: TraceRequest) => call<Trace>('/api/trace', 'POST', request)

/** 실행하지 않고 DB가 해석만 해 본다. 거절하면 그 DB 오류로 실패한다. */
export const parseSql = (sql: string) => call<{ ok: boolean }>('/api/preview/parse', 'POST', { sql })

/** ALTER TABLE … ADD 컬럼: 기존 행(앞쪽)과 새 컬럼에 들어갈 값(DEFAULT가 없으면 null) */
export type AddColumnPreview = { table: string; columns: string[]; rows: CellValue[][]; value: CellValue; total: number }
export const previewAddColumn = (request: { table: string; defaultValue?: string | null }) =>
  call<AddColumnPreview>('/api/preview/add-column', 'POST', request)

/** MERGE 미리보기 요청. source(테이블 이름)나 sourceSubquery(SELECT) 중 하나. */
export type MergeRequest = {
  target: string
  targetAlias?: string
  source?: string
  sourceSubquery?: string
  sourceAlias?: string
  on: string
  sets: { column: string; expr: string }[]
  updateWhere?: string
  deleteWhere?: string
  insertColumns: string[]
  insertValues: string[]
  insertWhere?: string
  /** 쓴 문장 그대로: 있으면 DB가 실행하지 않고 해석만 해 본다 */
  sql?: string
}
/** before·after: 짝이 맞아 바뀌는 행, deleted: DELETE WHERE로 지워지는지(없으면 null), inserted: 새로 들어가는 행 */
export type MergePreview = {
  table: string
  columns: string[]
  before: CellValue[][]
  after: CellValue[][]
  deleted: boolean[] | null
  changed: string[]
  updatedTotal: number
  deletedTotal: number | null
  inserted: CellValue[][]
  omitted: string[]
  insertedTotal: number
  /** 원본 두 행 이상과 짝이 맞는 대상 행 수. 0보다 크면 DB가 MERGE를 거부한다(ORA-30926). */
  duplicateTargets: number
}
export const previewMerge = (request: MergeRequest) => call<MergePreview>('/api/preview/merge', 'POST', request)

/** INSERT ALL·FIRST: INTO마다 들어갈 행. when이 null이면 조건 없음(조건부 문장에서는 ELSE). */
export type InsertMultiRequest = { mode: 'ALL' | 'FIRST'; select: string; branches: { when: string | null; table: string; columns: string[]; values: string[] }[]; sql?: string }
export type InsertMultiPreview = { sourceTotal: number; branches: { table: string; columns: string[]; rows: CellValue[][]; omitted: string[]; total: number }[] }
export const previewInsertMulti = (request: InsertMultiRequest) => call<InsertMultiPreview>('/api/preview/insert-multi', 'POST', request)

/** 되돌리며 미리보기: 실제로 실행한 뒤 되돌린 결과. exact가 false면 테이블이 커서 행 수만 비교했다. */
export type Rehearsal = {
  updateCount: number | null
  output: string[] | null
  tables: {
    table: string
    columns: string[]
    added: CellValue[][]
    removed: CellValue[][]
    addedCount: number
    removedCount: number
    beforeTotal: number
    afterTotal: number
    exact: boolean
  }[]
}
export const rehearse = (sql: string, tables: string[]) => call<Rehearsal>('/api/preview/rehearse', 'POST', { sql, tables })

/** 제약을 더할 때 어기는 행(앞쪽)과 그 수 */
export type ConstraintPreview = { table: string; columns: string[]; rows: CellValue[][]; violating: number; total: number }
export type ConstraintRequest = {
  table: string
  kind: 'PRIMARY' | 'UNIQUE' | 'CHECK' | 'NOT_NULL' | 'FOREIGN'
  columns: string[]
  check?: string
  refTable?: string
  refColumns?: string[]
}
export const previewConstraint = (request: ConstraintRequest) => call<ConstraintPreview>('/api/preview/constraint', 'POST', request)

/** 행 개수 제한으로 묻는 것. count가 null이면 OFFSET만. select는 결과 컬럼 식. */
export type LimitSampleRequest = {
  with?: string
  left: string
  leftSubquery?: string
  leftAlias?: string | null
  prior?: FromItem[]
  right?: string
  rightSubquery?: string
  on?: string
  cross?: boolean
  joinKind?: 'INNER' | 'LEFT' | 'RIGHT' | 'FULL'
  rightAlias?: string | null
  where?: string
  orderBy?: OrderItem[]
  select: string[]
  count: number | null
  offset: number
  syntax: 'FETCH' | 'LIMIT' | 'ROWNUM'
  /** FETCH FIRST n PERCENT */
  percent?: boolean
  /** FETCH … WITH TIES */
  ties?: boolean
}

/** pos: 결과 순서의 위치(0부터). skipped: OFFSET으로 건너뜀, kept: 남음, cut: 잘림 */
export type LimitRow = { pos: number; state: 'skipped' | 'kept' | 'cut'; values: CellValue[] }

/** total: 제한 전 행 수, resultCount: 남는 행 수(DB가 센 것), sorted: ROWNUM 뒤 ORDER BY로 정렬한 결과 */
export type LimitSample = {
  total: number
  resultCount: number
  offset: number
  count: number | null
  rows: LimitRow[]
  sorted: CellValue[][] | null
}

export const sampleLimit = (request: LimitSampleRequest, chunk?: number | null) =>
  call<LimitSample>(chunked('/api/sample/limit', chunk), 'POST', request)

/** 서브쿼리를 따로 실행한 결과: 앞쪽 몇 행과 전체 행 수 */
/** chunk: 데이터를 나눠 계산하는 중이라 첫 테이블을 지금 구간으로 바꿔 실행했으면 그 구간 */
export type SubquerySample = { columns: string[]; rows: CellValue[][]; total: number; chunk?: ChunkInfo | null }

/** 문장 안 첫 테이블 이름의 자리. 데이터를 나눠 계산할 때 이 자리만 구간으로 바꿔 실행한다. */
export type ResultHead = { start: number; end: number; alias: boolean }

/**
 * rows: 돌려받을 앞쪽 행 수(없으면 서버 기본 6, 최대 50).
 * chunk: 데이터를 나눠 계산하는 중이면 구간 번호와 첫 테이블 자리.
 */
export const sampleSubquery = (sql: string, withText?: string | null, rows?: number, chunk?: { index: number; head: ResultHead }) =>
  call<SubquerySample>(chunked('/api/sample/subquery', chunk?.index), 'POST', {
    sql,
    ...(withText ? { with: withText } : {}),
    ...(rows ? { rows } : {}),
    ...(chunk ? { head: chunk.head } : {}),
  })

/** 집합 연산: 가지마다 앞쪽 행과 그 행이 결과에 남는지(inResult), 전체 결과의 앞쪽 행 */
export type SetOpRequest = { with?: string; branches: string[]; whole: string; /** 최종 결과 행 수(없으면 6, 최대 50) */ resultRows?: number }
export type SetOpBranch = { columns: string[]; rows: CellValue[][]; inResult: boolean[]; total: number }
export type SetOpSample = { branches: SetOpBranch[]; columns: string[]; rows: CellValue[][]; total: number }
export const sampleSetOp = (req: SetOpRequest) => call<SetOpSample>('/api/sample/setop', 'POST', req)

/** 분석 함수: FROM 부분은 행 개수 제한 요청과 같다 */
export type WindowSampleRequest = Omit<LimitSampleRequest, 'count' | 'offset' | 'syntax' | 'orderBy'> & {
  partitionBy: string[]
  windowOrder: OrderItem[]
}
export type WindowRow = { values: CellValue[]; partition: CellValue[] }
export type WindowSample = { total: number; partitions: number; rows: WindowRow[] }
export const sampleWindow = (req: WindowSampleRequest, chunk?: number | null) =>
  call<WindowSample>(chunked('/api/sample/window', chunk), 'POST', req)

/** 테이블 프로필의 컬럼 한 줄. nulls·distinct가 null이면 DB가 그 집계를 거절한 것(error에 이유). 소수는 자릿수를 잃지 않게 글자로 올 수 있다. */
export type ProfileColumn = {
  name: string
  type: string
  nulls: number | null
  distinct: number | null
  min: CellValue
  max: CellValue
  avg: CellValue
  key: boolean
  error: string | null
}
/** DB가 전체 데이터로 정확히 센 테이블 프로필. committedOnly: 커밋하지 않은 변경은 빼고 셌다(DuckDB) */
export type TableProfile = { table: string; rows: number; columns: ProfileColumn[]; elapsedMs: number; committedOnly: boolean }
/** 자주 나오는 값(많은 순, 같으면 값 순, NULL은 맨 뒤). groups: 서로 다른 값(NULL 포함) 수 */
export type ProfileValues = {
  column: string
  values: { value: CellValue; count: number }[]
  groups: number
  rows: number
  /** 가변 길이 글자 컬럼만: 앞뒤 공백이 있는 행 수, 대소문자만 다른 값 묶음 수와 첫 묶음의 예(가장 작은 값·가장 큰 값) */
  text: { padded: number; caseGroups: number; caseExample: CellValue[] | null } | null
  elapsedMs: number
}
export const profileTable = (table: string) => call<TableProfile>('/api/profile', 'POST', { table })
export const profileValues = (table: string, column: string) => call<ProfileValues>('/api/profile/values', 'POST', { table, column })

/** 결과 비교의 다른 행: 그 행이 기준·비교 결과에 몇 번 있는지 */
export type CompareDiff = { values: CellValue[]; base: number; other: number }
/** DB가 전체 행으로 센 두 결과의 비교. 행 순서는 보지 않고 같은 행이 몇 번 있는지까지 센다. 컬럼은 순서로 맞춘다 */
export type Comparison = {
  columns: string[]
  otherColumns: string[]
  baseRows: number
  otherRows: number
  same: number
  differentGroups: number
  rows: CompareDiff[]
  truncated: boolean
  elapsedMs: number
}
export const compareResults = (base: string, other: string) => call<Comparison>('/api/compare', 'POST', { base, other })
