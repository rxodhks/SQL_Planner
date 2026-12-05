import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  commit,
  disconnect,
  getSession,
  listRelations,
  listTables,
  previewCsv,
  rollback,
  runQuery,
  explainSql,
  compareResults,
  type Relation,
  type SessionState,
  type TableInfo,
  ApiError,
  type QueryResult,
} from './api'
import { connectedGroups } from './graph'
import RelationPanel from './components/RelationPanel'
import { isCsvFile } from './columnTypes'
import ImportDialog, { type ImportState } from './components/ImportDialog'
import TableList from './components/TableList'
import ConnectionDialog from './components/ConnectionDialog'
import ResultGrid, { type ResultState, type Step, type StepOutcome } from './components/ResultGrid'
import SqlEditor, { runTarget, type RunTarget, type SqlEditorHandle } from './components/SqlEditor'
import { dangerOf, failedToCompile, pieceAt, sourceLine, splitScript, toRunnable } from './script'
import ConfirmRun, { type Risk } from './components/ConfirmRun'
import AskDialog, { type AskField } from './components/AskDialog'
import { substitutionAsk } from './editor/askSpecs'
import { acceptCommand, type BindVar, bindRefs, prepareBinds, printCommand, variableCommand } from './editor/binds'
import { defineCommand, planSubstitution, substitutionNames } from './editor/substitution'
import { Group, Panel, Separator } from 'react-resizable-panels'
import { useSavedLayout } from './layoutStorage'
import ChangeCanvas from './live/ChangeCanvas'
import { onExample } from './sqlBuilders'
import { readShape } from './live/queryShape'
import { derivedColumns, subqueriesToRun, useSamples, useSubqueries } from './live/useSamples'
import { useEmptyDiagnosis } from './live/useDiagnosis'
import { useRowTrace } from './live/useRowTrace'
import TableProfileView from './components/TableProfile'
import { formatSql } from './editor/format'
import { useQueryTabs } from './editor/useQueryTabs'

export default function App() {
  const [session, setSessionState] = useState<SessionState>({ connected: false })
  // 변화 칸이 지금 커밋된 데이터만 보는지(DuckDB에서 커밋하지 않은 변경이 있을 때): 실행·커밋·롤백·연결마다 맞춘다
  const [committedOnly, setCommittedOnly] = useState(false)
  const setSession = useCallback((s: SessionState) => {
    setSessionState(s)
    setCommittedOnly(!!s.canvasCommittedOnly)
  }, [])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  // 쿼리 탭: 탭마다 SQL과 결과를 따로 갖는다
  const queryTabs = useQueryTabs('SELECT * FROM dual')
  const { sql: sqlText, setSql: setSqlText, result, setResultIn } = queryTabs
  // 탭이 많아 가로로 스크롤될 때, 새로 열거나 고른 탭이 보이게 한다
  useEffect(() => {
    document.querySelector('.query-tab.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [queryTabs.activeId])
  /** 결과 비교의 기준: 그 결과를 낸 문장과 탭 이름 */
  const [baseline, setBaseline] = useState<{ sql: string; title: string } | null>(null)
  /** 이름을 바꾸는 중인 탭 */
  const [renaming, setRenaming] = useState<number | null>(null)
  const editorRef = useRef<SqlEditorHandle>(null)
  // 각 영역 크기: 경계선을 끌어 바꾸고, 더블클릭하면 기본 크기. 바꾼 크기는 다음에도 기억한다.
  const mainLayout = useSavedLayout('sqlp-main')
  const centerLayout = useSavedLayout('sqlp-center')
  // 커서·고른 범위는 그 탭의 것만 쓴다(탭을 옮기면 입력창이 새로 열려 커서가 맨 앞)
  const [picked, setPicked] = useState({ tab: queryTabs.activeId, from: 0, to: 0 })
  const selection = picked.tab === queryTabs.activeId ? picked : { from: 0, to: 0 }
  const setSelection = useCallback((r: { from: number; to: number }) => setPicked({ tab: queryTabs.activeId, ...r }), [queryTabs.activeId])
  /** 실행 전 확인 창. resolve(true)면 실행한다. */
  const [confirm, setConfirm] = useState<{ items: Risk[]; resolve: (run: boolean) => void } | null>(null)
  /** 치환 변수(&이름) 값을 묻는 중이면 물을 것과 답을 받을 곳 */
  const [ask, setAsk] = useState<{ title: string; heading?: string; note: string; fields: AskField[]; resolve: (values: string[] | null) => void } | null>(null)
  /** 값을 묻는 창(치환 변수·바인드 변수·ACCEPT)을 띄우고 답을 기다린다. 취소하면 null */
  const askFor = (spec: { title: string; heading?: string; note: string; fields: AskField[] }) =>
    new Promise<string[] | null>((resolve) => setAsk({ ...spec, resolve })).finally(() => setAsk(null))
  /** SQL*Plus처럼 연결해 쓰는 동안 남는 바인드 변수(VARIABLE) */
  const bindVars = useRef(new Map<string, BindVar>())
  /** SQL*Plus처럼 연결해 쓰는 동안 남는 치환 변수 정의(DEFINE, &&)와 SET DEFINE ON/OFF */
  const defines = useRef(new Map<string, string>())
  const defineOn = useRef(true)
  const running = queryTabs.running || confirm !== null || ask !== null
  const [tables, setTables] = useState<TableInfo[] | null>(null)
  const [tablesError, setTablesError] = useState<string | null>(null)
  const [importState, setImportState] = useState<ImportState | null>(null)
  const [dragging, setDragging] = useState(false)

  const [relations, setRelations] = useState<Relation[]>([])
  const [relationsLoading, setRelationsLoading] = useState(false)
  const [selectedTable, setSelectedTable] = useState<string | null>(null)
  // 캔버스 대표 행의 기준. 테이블 목록을 새로 받을 때(실행·가져오기·연결·롤백 후) 올려 다시 묻게 한다.
  const [dataVersion, setDataVersion] = useState(0)
  /** 변화 창에 연 테이블 프로필과, 지금 프로필 탭을 보고 있는지 */
  const [profile, setProfile] = useState<{ table: string; shown: boolean } | null>(null)

  const refreshRelations = useCallback(async () => {
    setRelationsLoading(true)
    try {
      setRelations((await listRelations()) ?? [])
    } catch {
      setRelations([])
    } finally {
      setRelationsLoading(false)
    }
  }, [])

  const refreshTables = useCallback(async () => {
    try {
      const list = (await listTables()) ?? []
      setTables(list)
      setDataVersion((v) => v + 1)
      setTablesError(null)
      setSelectedTable((s) => (s && list.some((t) => t.name === s) ? s : null))
      void refreshRelations()
    } catch (e) {
      setTables(null)
      setTablesError(e instanceof Error ? e.message : String(e))
    }
  }, [refreshRelations])

  const groups = useMemo(() => connectedGroups((tables ?? []).map((t) => t.name), relations), [tables, relations])

  // 입력하는 대로 캔버스가 바뀐다. 구조는 즉시 읽고, 값은 대표 행 API로 채운다.
  // 인라인 뷰·WHERE 속 서브쿼리는 먼저 따로 실행해 본다. 인라인 뷰의 컬럼을 알면 테이블처럼 다시 읽는다.
  // 커서가 있는 문장에 치환 변수(&이름)가 있으면 값은 실행할 때 묻는다: 그 전에는 변화 칸이 &를 DB에 보내지 않는다
  // oxlint-disable-next-line react/refs
  const cursorText = pieceAt(sqlText, selection.to)?.text ?? ''
  const substNames = defineOn.current ? substitutionNames(cursorText) : []
  // 바인드 변수(:이름)도 값은 실행할 때 넘긴다
  const bindNames = [...new Set(bindRefs(cursorText).map((r) => r.name))]
  const canSample = session.connected && tables !== null && substNames.length === 0 && bindNames.length === 0
  const waitingFor =
    substNames.length > 0
      ? `치환 변수(${substNames.map((n) => `&${n}`).join(', ')})는 실행할 때 값을 묻습니다. 값을 넣기 전에는 변화 칸이 미리 계산하지 않습니다`
      : bindNames.length > 0
        ? `바인드 변수(${bindNames.map((n) => `:${n}`).join(', ')})는 실행할 때 값을 넘깁니다. 값을 넣기 전에는 변화 칸이 미리 계산하지 않습니다`
        : null
  // 커서가 있는 문장 하나(PL/SQL 블록은 통째로). 되돌리며 미리보기가 이 문장을 실행해 본다.
  const cursorPiece = useMemo(() => {
    const pieces = splitScript(sqlText)
    return pieces.find((p) => p.from <= selection.to && selection.to <= p.end) ?? pieces.filter((p) => p.end <= selection.to).at(-1) ?? null
  }, [sqlText, selection.to])
  const firstShape = useMemo(() => readShape(sqlText, selection.to, tables ?? []), [sqlText, selection.to, tables])
  const subqueries = useSubqueries(subqueriesToRun(firstShape), canSample, dataVersion)
  const derived = useMemo(() => derivedColumns(subqueries), [subqueries])
  const shape = useMemo(
    () => (derived.size > 0 ? readShape(sqlText, selection.to, tables ?? [], derived) : firstShape),
    [derived, firstShape, sqlText, selection.to, tables],
  )
  // 전체로 계산하면 정해 둔 시간을 넘기는 큰 테이블: 첫 테이블을 1,000행씩 나눈 구간으로 계산한다.
  const headTable = shape.state === 'select' && shape.base.kind === 'table' ? shape.base.table.name : null
  const [chunk, setChunk] = useState<{ table: string; index: number; version: number } | null>(null)
  const activeChunk = chunk && chunk.table === headTable && chunk.version === dataVersion ? chunk.index : null
  // 변화 칸 최종 결과를 펼친 행 수. 펼치면 다른 쿼리를 써도 접을 때까지 유지한다.
  const [resultRows, setResultRows] = useState<number | null>(null)
  const samples = useSamples(shape, canSample, dataVersion, subqueries, activeChunk, resultRows)
  // 최종 결과가 0행이면 어느 단계에서 행이 다 빠졌는지 묻는다
  const diagnosis = useEmptyDiagnosis(shape, samples.result, canSample, dataVersion)
  const rowTrace = useRowTrace(shape, samples.result, canSample, dataVersion)
  // 지금 SQL의 값을 아직 다 받지 못했으면 변화 칸이 계산 중이다(먼저 따로 실행하는 서브쿼리 포함).
  const canvasBusy = canSample && (!!samples.pending || [...subqueries.values()].some((l) => l.status === 'loading'))
  // 최종 결과는 첫 테이블 자리를 알 때만(그 자리를 구간으로 바꿔 다시 물을 수 있을 때) 나눠 계산하는 계기가 된다.
  const resultChunkable = shape.state === 'select' && !!shape.result?.head
  const timedOut = [
    samples.base, samples.filtered, samples.join, samples.grouped, samples.limited, samples.windowed, samples.projected, samples.preview, samples.chain,
    ...(resultChunkable ? [samples.result] : []),
  ].some((l) => l.status === 'error' && l.timeout)
  useEffect(() => {
    if (timedOut && activeChunk === null && headTable) setChunk({ table: headTable, index: 0, version: dataVersion })
  }, [timedOut, activeChunk, headTable, dataVersion])
  const changeChunk = useCallback((index: number) => {
    setChunk((c) => (c ? { ...c, index } : c))
  }, [])
  const joinOnExample = useMemo(() => {
    if (shape.state !== 'select' || shape.base.kind !== 'table' || shape.join?.table.kind !== 'table') return null
    const named = (slot: { table: { name: string }; alias: string | null }) => ({ name: slot.table.name, alias: slot.alias })
    return onExample(named(shape.base), named(shape.join.table), relations)
  }, [shape, relations])

  useEffect(() => {
    if (session.connected) {
      void refreshTables()
    } else {
      setTables(null)
      setTablesError(null)
      setRelations([])
      setSelectedTable(null)
      setProfile(null)
    }
  }, [session, refreshTables])

  async function startImport(file: File) {
    setImportState({ kind: 'loading', fileName: file.name })
    try {
      setImportState({ kind: 'ready', preview: await previewCsv(file) })
    } catch (e) {
      setImportState({ kind: 'failed', fileName: file.name, message: e instanceof Error ? e.message : String(e) })
    }
  }

  function onDragOver(e: DragEvent) {
    if (!e.dataTransfer?.types?.includes('Files')) return
    e.preventDefault()
    setDragging(true)
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer?.files?.[0]
    if (!file) return
    if (!isCsvFile(file)) {
      setStatus('CSV(.csv, .tsv, .txt) 파일만 가져올 수 있습니다')
      return
    }
    void startImport(file)
  }

  /** 지금 탭의 결과가 조회 결과면 그 문장(비교 기준으로 두거나 기준과 비교할 수 있다) */
  const comparable = result.kind === 'done' && result.result.columns.length > 0 && result.sql ? result.sql : null
  const activeTitle = queryTabs.tabs.find((t) => t.id === queryTabs.activeId)?.title ?? ''

  /** 기준 결과와 지금 탭의 결과를 DB가 전체 행으로 비교한다. 비교 결과는 지금 탭에 보인다 */
  async function compareWithBaseline() {
    if (!baseline || !comparable || running) return
    const tabId = queryTabs.activeId
    const otherTitle = activeTitle
    setResultIn(tabId, { kind: 'running' })
    try {
      const comparison = await compareResults(baseline.sql, comparable)
      setResultIn(tabId, { kind: 'compare', comparison, baseTitle: baseline.title, otherTitle })
    } catch (e) {
      setResultIn(tabId, { kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  /** 정렬: 고른 부분이 있으면 그 부분만, 없으면 글 전체. 뜻이 바뀔 수 있으면 하지 않고 이유를 알린다 */
  function formatEditor(from: number, to: number) {
    const [start, end] = from === to ? [0, sqlText.length] : [Math.min(from, to), Math.max(from, to)]
    const part = sqlText.slice(start, end)
    if (!part.trim()) return
    const r = formatSql(part, session.connected ? session.engine : undefined)
    if ('error' in r) {
      setStatus(r.error)
      return
    }
    if (r.text !== part) editorRef.current?.replaceRange(start, end, r.text)
    setStatus(null)
  }

  /** 실행 계획: 커서가 있는 문장(또는 고른 한 문장)을 실제로 실행해 DB가 쓴 계획을 받는다(데이터를 바꾸는 문장은 서버가 되돌린다). */
  async function explain(target: RunTarget | null) {
    if (running || !target) return
    // 결과는 실행을 시작한 탭에 넣는다(그사이 다른 탭으로 옮겨도)
    const tabId = queryTabs.activeId
    const setResult = (r: ResultState) => setResultIn(tabId, r)
    if (!session.connected) {
      setResult({ kind: 'error', message: '먼저 데이터베이스에 연결하세요' })
      return
    }
    const pieces = splitScript(target.text)
    if (pieces.length === 0) return
    if (pieces.length > 1) {
      setResult({ kind: 'error', message: '실행 계획은 한 문장씩 볼 수 있습니다. 볼 문장에 커서를 두거나 한 문장만 고르세요' })
      return
    }
    const job = toRunnable(pieces[0])
    if ('note' in job) {
      setResult({ kind: 'note', note: job.note })
      return
    }
    setResult({ kind: 'running' })
    try {
      setResult({ kind: 'plan', plan: await explainSql(job.sql), sql: job.sql })
    } catch (e) {
      setResult({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    }
  }

  /**
   * 실행. 문장이 하나면 그 결과를, 여러 개면(선택한 글이나 스크립트 실행) 차례로 실행하며 기록을 보여 준다.
   * 오류나 컴파일 오류가 나면 거기서 멈춘다. SQL*Plus 명령은 바꾸거나(EXEC) 안내만 한다.
   */
  async function run(target: RunTarget | null) {
    if (running || !target) return
    const tabId = queryTabs.activeId
    const setResult = (r: ResultState) => setResultIn(tabId, r)
    if (!session.connected) {
      setResult({ kind: 'error', message: '먼저 데이터베이스에 연결하세요' })
      return
    }
    const firstLine = sqlText.slice(0, target.offset).split('\n').length
    const pieces = splitScript(target.text).map((p) => ({ ...p, line: firstLine + p.line - 1 }))
    if (pieces.length === 0) return
    // 되돌릴 수 없거나 모든 행을 바꾸는 문장은 한 번 묻는다(스크립트는 모아서 한 번).
    const risks: Risk[] = []
    for (const p of pieces) {
      const job = toRunnable(p)
      const danger = 'sql' in job ? dangerOf(job.sql) : null
      if (danger) risks.push({ line: p.line, text: danger })
    }
    if (risks.length > 0) {
      const go = await new Promise<boolean>((resolve) => setConfirm({ items: risks, resolve }))
      setConfirm(null)
      if (!go) {
        setResult({ kind: 'note', note: '실행을 취소했습니다' })
        return
      }
    }
    // 치환 변수 값을 묻다가 취소하면 거기서 멈춘다
    let cancelled = false
    const once = async (p: (typeof pieces)[number]): Promise<StepOutcome> => {
      // DEFINE·UNDEFINE·SET DEFINE은 SQL*Plus처럼 여기서 처리한다(서버에 보내지 않는다)
      const command = p.kind === 'sqlplus' ? defineCommand(p.text) : null
      if (command) {
        if (command.kind === 'define') {
          defines.current.set(command.name, command.value)
          return { kind: 'note', note: `DEFINE ${command.name} = "${command.value}"` }
        }
        if (command.kind === 'show') {
          const value = defines.current.get(command.name)
          return { kind: 'note', note: value === undefined ? `${command.name}: 정의되지 않았습니다` : `DEFINE ${command.name} = "${value}"` }
        }
        if (command.kind === 'undefine') {
          command.names.forEach((n) => defines.current.delete(n))
          return { kind: 'note', note: `UNDEFINE ${command.names.join(' ')}` }
        }
        defineOn.current = command.on
        return { kind: 'note', note: `SET DEFINE ${command.on ? 'ON' : 'OFF'}: 치환 변수(&)를 ${command.on ? '바꿉니다' : '바꾸지 않고 그대로 보냅니다'}` }
      }
      // VARIABLE·PRINT·ACCEPT도 SQL*Plus처럼 여기서 처리한다
      if (p.kind === 'sqlplus') {
        const v = variableCommand(p.text)
        if (v) {
          if (v.kind === 'error') return { kind: 'error', message: v.message }
          if (v.kind === 'declare') {
            bindVars.current.set(v.name, { type: v.type, value: null })
            return { kind: 'note', note: `VARIABLE ${v.name} ${v.type}` }
          }
          if (v.kind === 'show') {
            const b = bindVars.current.get(v.name)
            return { kind: 'note', note: b ? `VARIABLE ${v.name} ${b.type}` : `SP2-0552: 바인드 변수 "${v.name}"이(가) 선언되지 않았습니다` }
          }
          const all = [...bindVars.current].map(([n, b]) => `${n} ${b.type}`)
          return { kind: 'note', note: all.length ? `바인드 변수: ${all.join(', ')}` : '선언한 바인드 변수가 없습니다' }
        }
        const printed = printCommand(p.text)
        if (printed) {
          const names = printed.length ? printed : [...bindVars.current.keys()]
          const missing = names.find((n) => !bindVars.current.has(n))
          if (missing) return { kind: 'error', message: `SP2-0552: 바인드 변수 "${missing}"이(가) 선언되지 않았습니다` }
          if (names.length === 0) return { kind: 'note', note: '선언한 바인드 변수가 없습니다' }
          const only = names.length === 1 ? bindVars.current.get(names[0])! : null
          if (only && only.type === 'REFCURSOR') {
            const cursor = only.value as { columns: string[]; rows: unknown[][]; truncated: boolean } | null
            if (!cursor) return { kind: 'error', message: `SP2-0625: ${names[0]} 커서가 열려 있지 않습니다(PRINT 전에 OPEN하세요)` }
            // SQL*Plus처럼 한 번 보여 준 커서는 닫힌다
            only.value = null
            return { kind: 'done', result: { columns: cursor.columns, rows: cursor.rows as QueryResult['rows'], truncated: cursor.truncated, updateCount: null, elapsedMs: 0 }, sourceLine: null }
          }
          const row = names.map((n) => {
            const b = bindVars.current.get(n)!
            return b.type === 'REFCURSOR' ? '(REFCURSOR: 따로 PRINT하세요)' : (b.value as QueryResult['rows'][number][number] ?? null)
          })
          return { kind: 'done', result: { columns: names, rows: [row], truncated: false, updateCount: null, elapsedMs: 0 }, sourceLine: null }
        }
        const accept = acceptCommand(p.text)
        if (accept) {
          const number = accept.type === 'NUMBER' || accept.type.startsWith('BINARY')
          const got = await askFor({
            title: 'ACCEPT 입력',
            heading: 'ACCEPT',
            note: accept.prompt ?? `${accept.name} 값을 입력하세요`,
            fields: [
              {
                label: accept.name,
                initial: accept.initial,
                hidden: accept.hide,
                check: number ? (value) => (value.trim() !== '' && !Number.isNaN(Number(value)) ? null : `"${value}"은(는) 올바른 숫자가 아닙니다`) : undefined,
              },
            ],
          })
          if (!got) {
            cancelled = true
            return { kind: 'note', note: '실행을 취소했습니다' }
          }
          defines.current.set(accept.name.toUpperCase(), number ? got[0].trim() : got[0])
          return { kind: 'note', note: accept.hide ? `ACCEPT ${accept.name.toUpperCase()} (값은 숨김)` : `ACCEPT ${accept.name.toUpperCase()} = "${got[0]}"` }
        }
      }
      const job = toRunnable(p)
      if ('note' in job) return { kind: 'note', note: job.note }
      let sql = job.sql
      if (defineOn.current) {
        const plan = planSubstitution(sql, defines.current)
        let answers: string[] = []
        if (plan.asks.length > 0) {
          const got = await askFor(substitutionAsk(plan.asks))
          if (!got) {
            cancelled = true
            return { kind: 'note', note: '실행을 취소했습니다' }
          }
          answers = got
        }
        const out = plan.apply(answers)
        sql = out.sql
        defines.current = out.defined
      }
      // 바인드 변수(:이름): 선언하지 않은 것은 값을 묻고, 값은 글에 붙이지 않고 ?자리에 넘긴다
      const refs = bindRefs(sql)
      let prepared: ReturnType<typeof prepareBinds> | null = null
      if (refs.length > 0) {
        const missing: string[] = []
        for (const r of refs) {
          const key = r.name.toUpperCase()
          if (!bindVars.current.has(key) && !missing.some((m) => m.toUpperCase() === key)) missing.push(r.name)
        }
        const asked = new Map<string, string>()
        if (missing.length > 0) {
          const got = await askFor({
            title: '바인드 변수 입력',
            heading: '바인드 변수 값 입력',
            note: 'SQL Developer처럼 값을 바인드로 넘깁니다(SQL 글에 붙이지 않음). 빈 칸은 NULL입니다. 값을 남겨 두려면 VARIABLE로 선언하세요.',
            fields: missing.map((n) => ({ label: n, mark: ':' })),
          })
          if (!got) {
            cancelled = true
            return { kind: 'note', note: '실행을 취소했습니다' }
          }
          missing.forEach((n, i) => asked.set(n.toUpperCase(), got[i]))
        }
        prepared = prepareBinds(sql, p.kind === 'plsql' || /^\s*(BEGIN|DECLARE)\b/i.test(sql) ? 'plsql' : 'sql', bindVars.current, asked)
      }
      try {
        const result = prepared ? await runQuery(prepared.sql, prepared.params) : await runQuery(sql)
        setCommittedOnly(!!result.canvasCommittedOnly)
        // 블록이 바꾼 값을 선언한 바인드 변수에 돌려받는다
        prepared?.outs.forEach((key, i) => {
          const b = bindVars.current.get(key)
          if (b && result.binds) b.value = result.binds[i] ?? null
        })
        // 바인드 값으로 실행한 결과는 같은 글로 다시 실행해 비교할 수 없다
        return { kind: 'done', result, sourceLine: sourceLine(p), sql: prepared ? undefined : sql }
      } catch (e) {
        // DuckDB는 오류로 트랜잭션이 취소될 수 있다: 변화 칸이 어떤 데이터를 보는지 세션에 다시 묻는다
        getSession()
          .then((s) => setCommittedOnly(!!s?.canvasCommittedOnly))
          .catch(() => {})
        return { kind: 'error', message: e instanceof Error ? e.message : String(e), output: e instanceof ApiError ? e.output : null }
      }
    }
    if (pieces.length === 1) {
      setResult({ kind: 'running' })
      const o = await once(pieces[0])
      setResult(o.kind === 'done' ? { kind: 'done', result: o.result, sourceLine: o.sourceLine, sql: o.sql } : o)
      if (o.kind === 'done' && o.result.columns.length === 0) void refreshTables()
      return
    }
    const steps: Step[] = []
    let changedSomething = false
    setResult({ kind: 'script', steps: [], running: true, total: pieces.length })
    for (const p of pieces) {
      const o = await once(p)
      steps.push({ line: p.line, text: p.text, outcome: o })
      if (o.kind === 'done' && o.result.columns.length === 0) changedSomething = true
      const stop = cancelled || o.kind === 'error' || (o.kind === 'done' && failedToCompile(o.result))
      const last = stop || steps.length === pieces.length
      setResult({ kind: 'script', steps: [...steps], running: !last, total: pieces.length })
      if (stop) break
    }
    if (changedSomething) void refreshTables()
  }

  useEffect(() => {
    getSession()
      .then(setSession)
      .catch((e: unknown) => setStatus(e instanceof Error ? e.message : String(e)))
  }, [setSession])

  const closeDialog = useCallback(() => setDialogOpen(false), [])

  async function act(action: () => Promise<unknown>, done: string) {
    try {
      await action()
      setStatus(done)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div
      className="app"
      data-testid="app"
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        // 창 밖으로 나가면 relatedTarget이 없다.
        if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <header className="header">
        <div className="brand">SQL Planner</div>

        <div className="session">
          <span className={session.connected ? 'dot on' : 'dot'} aria-hidden="true" />
          {session.connected ? (
            <>
              <span className="session-engine">{session.engineLabel ?? session.engine}</span>
              <span className="muted">{session.label}</span>
            </>
          ) : (
            <span className="muted">연결 안 됨</span>
          )}
        </div>
        {session.connected ? (
          <>
            <button className="btn" onClick={() => setDialogOpen(true)}>
              엔진 변경
            </button>
            <button
              className="btn"
              onClick={() => act(() => disconnect().then(setSession), '연결을 해제했습니다')}
            >
              연결 해제
            </button>
          </>
        ) : (
          <button className="btn" onClick={() => setDialogOpen(true)}>
            연결
          </button>
        )}

        <div className="spacer" />
      </header>

      <div className="body">
        <nav className="stripe" aria-label="도구 창" />
        <Group id="sqlp-main" orientation="horizontal" className="main-group" {...mainLayout}>
          <Panel id="side" defaultSize={232} minSize={160} maxSize={480} groupResizeBehavior="preserve-pixel-size">
            <section className="side win" aria-label="테이블">
              <TableList
                tables={tables}
                groups={groups}
                selected={selectedTable}
                error={session.connected ? tablesError : null}
                onFile={startImport}
                onSelect={setSelectedTable}
                onProfile={(table) => setProfile({ table, shown: true })}
              />
            </section>
          </Panel>
          <Separator className="resize-handle" aria-label="테이블 목록 너비 조절" />
          <Panel id="center" minSize={420}>
            <main className="center">
              <Group id="sqlp-center" orientation="vertical" {...centerLayout}>
                <Panel id="editor" defaultSize={220} minSize={140} groupResizeBehavior="preserve-pixel-size">
                <section className="editor-panel win" aria-label="SQL 입력">
                  {/* 1줄: 탭만(많으면 가로로 스크롤). 2줄: 기능 버튼(탭을 바꿔도 같은 자리) */}
                  <div className="editor-tabs win-head">
                    <div
                      className="query-tabs"
                      role="tablist"
                      aria-label="쿼리 탭"
                      onWheel={(e) => {
                        // 일반 마우스 휠(세로)로도 넘친 탭을 옆으로 넘긴다. 가로 휠(트랙패드)은 브라우저에 맡긴다
                        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
                      }}
                    >
                      {queryTabs.tabs.map((t) =>
                        renaming === t.id ? (
                          <input
                            key={t.id}
                            className="tab-rename"
                            aria-label="탭 이름"
                            defaultValue={t.title}
                            autoFocus
                            onFocus={(e) => e.currentTarget.select()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                queryTabs.rename(t.id, e.currentTarget.value)
                                setRenaming(null)
                              } else if (e.key === 'Escape') setRenaming(null)
                            }}
                            onBlur={(e) => {
                              queryTabs.rename(t.id, e.currentTarget.value)
                              setRenaming(null)
                            }}
                          />
                        ) : (
                          <span key={t.id} className={t.id === queryTabs.activeId ? 'query-tab active' : 'query-tab'}>
                            <button
                              role="tab"
                              className="tab"
                              aria-selected={t.id === queryTabs.activeId}
                              title="두 번 누르면 이름을 바꿉니다"
                              onClick={() => queryTabs.select(t.id)}
                              onDoubleClick={() => setRenaming(t.id)}
                            >
                              {t.title}
                            </button>
                            {queryTabs.tabs.length > 1 && (
                              <button
                                className="tab-close"
                                aria-label={`${t.title} 탭 닫기`}
                                disabled={t.result.kind === 'running' || (t.result.kind === 'script' && t.result.running)}
                                onClick={() => queryTabs.close(t.id)}
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ),
                      )}
                    </div>
                    <button className="tab-add" aria-label="새 쿼리 탭" title="새 쿼리 탭" onClick={queryTabs.add}>
                      +
                    </button>
                    {queryTabs.closed && (
                      <button className="tab-reopen" aria-label="닫은 탭 다시 열기" title={`닫은 탭 다시 열기: ${queryTabs.closed.title}`} onClick={queryTabs.reopen}>
                        ↺
                      </button>
                    )}
                  </div>
                  <div className="editor-toolbar">
                    <div className="run-tools" role="toolbar" aria-label="쿼리 실행">
                      <button
                        className="tool tool-run"
                        title="실행 (Ctrl+Enter)"
                        aria-keyshortcuts="Control+Enter"
                        disabled={!session.connected || running}
                        onClick={() => run(runTarget(sqlText, selection.from, selection.to))}
                      >
                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                          <path d="M2 1.2l7 3.8-7 3.8z" fill="currentColor" />
                        </svg>
                        실행
                      </button>
                      <button
                        className="tool"
                        title="실행 계획: 문장을 실제로 실행해 DB가 쓴 계획과 실제 행 수를 봅니다(INSERT·UPDATE·DELETE·MERGE는 실행한 뒤 되돌림)"
                        aria-label="실행 계획"
                        disabled={!session.connected || running}
                        onClick={() => explain(runTarget(sqlText, selection.from, selection.to))}
                      >
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M2 2h3M4 6h3M6 10h4M3 2v4h1M5 6v4h1" fill="none" stroke="currentColor" strokeWidth="1.2" />
                        </svg>
                        계획
                      </button>
                      <button
                        className="tool"
                        title="스크립트 실행 (F5): 모든 문장을 차례로"
                        aria-label="스크립트 실행"
                        aria-keyshortcuts="F5"
                        disabled={!session.connected || running}
                        onClick={() => run(runTarget(sqlText, 0, 0, true))}
                      >
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M1.5 2.5h5M1.5 6h5M1.5 9.5h5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                          <path d="M8 3.2l3 2.8-3 2.8z" fill="currentColor" />
                        </svg>
                        스크립트
                      </button>
                      <button
                        className="tool"
                        title="정렬 (Shift+Alt+F): 고른 부분, 없으면 전체를 절마다 나눠 들여 씁니다"
                        aria-label="정렬"
                        aria-keyshortcuts="Shift+Alt+F"
                        onClick={() => formatEditor(selection.from, selection.to)}
                      >
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M1.5 2.5h9M3.5 5h7M3.5 7.5h7M1.5 10h9" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                        </svg>
                        정렬
                      </button>
                      <span className="tool-sep" aria-hidden="true" />
                      <button className="tool" title="커밋" disabled={!session.connected} onClick={() =>
                        act(async () => {
                          await commit()
                          setCommittedOnly(false)
                        }, '커밋했습니다')
                      }>
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M2.5 6.5l2.3 2.3 4.7-5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        커밋
                      </button>
                      <button
                        className="tool"
                        title="롤백"
                        disabled={!session.connected}
                        onClick={() =>
                          act(async () => {
                            await rollback()
                            setCommittedOnly(false)
                            void refreshTables()
                          }, '롤백했습니다')
                        }
                      >
                        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M4 2.5L1.8 4.7 4 6.9" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                          <path d="M2 4.7h5.2a2.8 2.8 0 010 5.6H5.5" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" />
                        </svg>
                        롤백
                      </button>
                    </div>
                    <span className="editor-hint">
                      <kbd>Ctrl+Enter</kbd> 커서 문장 · <kbd>F5</kbd> 스크립트
                    </span>
                  </div>
                  <SqlEditor
                    key={queryTabs.activeId}
                    ref={editorRef}
                    value={sqlText}
                    onChange={setSqlText}
                    onRun={run}
                    onFormat={formatEditor}
                    onSelectionChange={(from, to) => setSelection({ from, to })}
                    completion={() => (session.connected && tables ? { tables, relations, engine: session.engine } : null)}
                  />
                </section>
                </Panel>
                <Separator className="resize-handle" aria-label="쿼리 입력창 높이 조절" />
                <Panel id="canvas" minSize={120}>
                <section className="canvas-panel win" aria-label="변화" aria-busy={canvasBusy}>
                  <div className="win-head">
                    {profile ? (
                      <div className="panel-tabs canvas-tabs" role="tablist" aria-label="변화 창">
                        <button role="tab" className={profile.shown ? 'tab' : 'tab active'} aria-selected={!profile.shown} onClick={() => setProfile({ ...profile, shown: false })}>
                          변화
                        </button>
                        <button role="tab" className={profile.shown ? 'tab active' : 'tab'} aria-selected={profile.shown} onClick={() => setProfile({ ...profile, shown: true })}>
                          프로필 · {profile.table}
                        </button>
                        <button className="tab-close" aria-label="프로필 닫기" onClick={() => setProfile(null)}>
                          ×
                        </button>
                      </div>
                    ) : (
                      <h2 className="panel-title">변화</h2>
                    )}
                  </div>
                  {profile?.shown && session.connected && (
                    <div className="canvas-scroll">
                      <TableProfileView table={profile.table} version={dataVersion} engine={session.engine} />
                    </div>
                  )}
                  {/* 머리글은 고정하고 캔버스만 스크롤한다. 프로필을 보는 동안에도 계산은 이어 가도록 숨기기만 한다 */}
                  <div className="canvas-scroll" hidden={!!profile?.shown && session.connected}>
                    <ChangeCanvas
                      shape={shape}
                      samples={samples}
                      connected={session.connected}
                      diagnosis={diagnosis}
                      rowTrace={rowTrace}
                      waitingFor={waitingFor}
                      committedOnly={committedOnly}
                      tablesLoading={tables === null && !tablesError}
                      onExample={joinOnExample}
                      statement={cursorPiece?.text ?? null}
                      plsql={cursorPiece?.kind === 'plsql'}
                      tables={tables ?? []}
                      onChunk={changeChunk}
                      resultRows={resultRows}
                      onResultRows={setResultRows}
                    />
                  </div>
                </section>
                </Panel>
                <Separator className="resize-handle" aria-label="결과 높이 조절" />
                <Panel id="result" defaultSize={196} minSize={90} groupResizeBehavior="preserve-pixel-size">
                <section className="result-panel win" aria-label="결과">
                  <div className="panel-tabs win-head result-head">
                    <span className="tab active">결과</span>
                    <div className="compare-tools" role="toolbar" aria-label="결과 비교">
                      {baseline && (
                        <span className="baseline" title={baseline.sql}>
                          기준: {baseline.title}
                          <button className="tab-close" aria-label="비교 기준 지우기" onClick={() => setBaseline(null)}>
                            ×
                          </button>
                        </span>
                      )}
                      {comparable && (!baseline || baseline.sql !== comparable) && (
                        <button className="tool" title="이 결과를 비교 기준으로 둡니다. 다른 결과를 낸 뒤 '기준과 비교'를 누르세요" onClick={() => setBaseline({ sql: comparable, title: activeTitle })}>
                          비교 기준으로
                        </button>
                      )}
                      {comparable && baseline && baseline.sql !== comparable && (
                        <button className="tool" title="DB가 두 결과를 전체 행으로 비교합니다(행 순서는 보지 않음)" disabled={running} onClick={compareWithBaseline}>
                          기준과 비교
                        </button>
                      )}
                    </div>
                  </div>
                  <ResultGrid state={result} onJump={(line, col) => editorRef.current?.goTo(line, col)} />
                </section>
                </Panel>
              </Group>
            </main>
          </Panel>
          <Separator className="resize-handle" aria-label="관계도 너비 조절" />
          <Panel id="relations" defaultSize={264} minSize={200} maxSize={560} groupResizeBehavior="preserve-pixel-size">
            <section className="relations win" aria-label="관계도">
              <RelationPanel
                tables={tables ?? []}
                relations={relations}
                groups={groups}
                selected={selectedTable}
                loading={relationsLoading}
                onSelect={setSelectedTable}
                onChanged={refreshRelations}
                onWriteJoin={(sql) => {
                  editorRef.current?.replaceAll(sql)
                  setStatus('JOIN 쿼리를 입력창에 넣었습니다. 실행해 보세요')
                }}
              />
            </section>
          </Panel>
        </Group>
      </div>

      <footer className="statusbar">
        <span>{session.connected ? session.label : '연결 안 됨'}</span>
        <span role="status">{status}</span>
      </footer>

      {importState && (
        <ImportDialog
          key={importState.kind === 'ready' ? importState.preview.id : importState.kind}
          state={importState}
          onClose={() => setImportState(null)}
          onImported={(r) => {
            setImportState(null)
            setStatus(`${r.tableName} 테이블을 만들고 ${r.rowCount.toLocaleString('ko-KR')}행을 넣었습니다`)
            void refreshTables()
          }}
        />
      )}

      {dragging && <div className="drop-hint">CSV를 놓으면 테이블로 가져옵니다</div>}

      {confirm && <ConfirmRun items={confirm.items} onAnswer={confirm.resolve} />}
      {ask && <AskDialog title={ask.title} heading={ask.heading} note={ask.note} fields={ask.fields} onAnswer={ask.resolve} />}

      <ConnectionDialog
        open={dialogOpen}
        onClose={closeDialog}
        onConnected={(s) => {
          setSession(s)
          setDialogOpen(false)
          setStatus(`${s.engineLabel ?? s.engine ?? ''}에 연결되었습니다`)
        }}
      />
    </div>
  )
}
