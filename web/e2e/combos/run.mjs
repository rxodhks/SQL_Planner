// SQL 조합 자동 테스트: 문장마다 화면에 입력하고, 변화 칸이 계산을 마치면 DB가 직접 실행한 결과와 비교한다.
// 약속: DB가 받아들이는 SQL이면 변화 칸이 바뀌고(안내·오류 없이 최종 결과가 DB와 같고),
//       DB가 거절하는 SQL이면 변화 칸이 오류를 보여 준다.
// 사용: ENGINE=h2|duckdb|oracle node e2e/combos/run.mjs
//   환경변수: BASE_URL(화면, 기본 http://localhost:5173), SHARD("0/2" = 둘로 나눈 것 중 첫째), FILTER(아이디 정규식),
//             REPORT_DIR(보고서 폴더), ORACLE_SERVICE·ORACLE_USER·ORACLE_PASSWORD, DEMO=1(데모 페이지: 브라우저 안 엔진)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium } from 'playwright'
import { allCases } from './cases.mjs'
import { DATA, DDL, TABLES } from './fixtures.mjs'

const ENGINE = process.env.ENGINE ?? 'h2'
const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const DEMO = process.env.DEMO === '1'
const [shardIndex, shardCount] = (process.env.SHARD ?? '0/1').split('/').map(Number)
// FILTER가 없으면 e2e/combos/focus.txt(있으면)의 정규식으로 고른다. 고친 것만 다시 돌려 볼 때 쓴다.
const focusFile = new URL('./focus.txt', import.meta.url)
const focus = process.env.FILTER ?? (existsSync(focusFile) ? readFileSync(focusFile, 'utf8').trim() : '')
const FILTER = focus ? new RegExp(focus) : null
const REPORT_DIR = process.env.REPORT_DIR ?? 'combo-report'
const SETTLE_MS = 300
mkdirSync(REPORT_DIR, { recursive: true })

// CHROME_PATH: 설치된 크롬을 쓸 때(내려받은 Playwright 브라우저가 없는 곳)
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(String(e)))

// ── DB에 직접 묻기(정답) ────────────────────────────────────────────
async function api(path, body) {
  if (DEMO) {
    return page.evaluate(
      async ([p, b]) => {
        const a = window.__sqlpApi
        try {
          if (p === '/api/query') return { ok: true, data: await a.runQuery(b.sql) }
          if (p === '/api/query/count') return { ok: true, data: await a.queryCount(b.id) }
          if (p === '/api/session/rollback') return { ok: true, data: await a.rollback() }
          if (p === '/api/session/commit') return { ok: true, data: await a.commit() }
          return { ok: true, data: null }
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) }
        }
      },
      [path, body],
    )
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  if (!res.ok) return { ok: false, error: json?.error ?? json?.message ?? text.slice(0, 300) }
  return { ok: true, data: json }
}

const show = (v) => (v === null ? 'NULL' : String(v))

async function truthOf(c) {
  const r = await api('/api/query', { sql: c.sql })
  await api('/api/session/rollback')
  if (!r.ok) return { ok: false, error: r.error }
  const d = r.data
  if (c.kind === 'dml' || (d.updateCount !== null && d.updateCount !== undefined && d.columns.length === 0)) {
    return { ok: true, updateCount: d.updateCount ?? 0, rows: [], total: 0 }
  }
  let total = d.rows.length
  if (d.pageId) {
    const n = await api('/api/query/count', { id: d.pageId })
    total = n.ok ? n.data.total : -1
  }
  return { ok: true, columns: d.columns, rows: d.rows.map((row) => row.map(show)), total, truncated: d.truncated }
}

// ── 준비: 연결, 데이터 ──────────────────────────────────────────────
async function setup() {
  if (!DEMO) {
    const info =
      ENGINE === 'oracle'
        ? {
            engine: 'ORACLE',
            host: 'localhost',
            port: 1521,
            serviceName: process.env.ORACLE_SERVICE ?? 'FREEPDB1',
            username: process.env.ORACLE_USER ?? 'planner',
            password: process.env.ORACLE_PASSWORD ?? 'planner',
          }
        : { engine: ENGINE === 'duckdb' ? 'DUCKDB' : 'H2' }
    const r = await api('/api/session/connect', info)
    if (!r.ok) throw new Error(`연결 실패: ${r.error}`)
  }
  await page.goto(BASE_URL)
  if (DEMO) {
    // 데모는 다시 열면 브라우저 안 DB가 비므로, 화면에서 스크립트(F5)로 만든다(그러면 테이블 목록도 새로 받는다)
    await page.waitForFunction(() => !!window.__sqlpApi)
    const script = [...DDL, ...DATA].map((s) => `${s.replace(/DATE '([^']*)'/g, "'$1'")};`).join('\n')
    await setSql(script)
    await page.keyboard.press('F5')
    await page.getByText(/^CB_EMP$/i).first().waitFor({ timeout: 30000 })
    return
  }
  for (const t of TABLES) await api('/api/query', { sql: `DROP TABLE ${t}` })
  await api('/api/session/rollback')
  for (const raw of [...DDL, ...DATA]) {
    // 데모 엔진(alasql)은 DATE '…' 글자를 모른다
    const sql = DEMO ? raw.replace(/DATE '([^']*)'/g, "'$1'") : raw
    const r = await api('/api/query', { sql })
    if (!r.ok) throw new Error(`데이터 준비 실패: ${sql}\n${r.error}`)
  }
  await api('/api/session/commit')
  // 테이블 목록을 새로 받도록 다시 연다
  await page.goto(BASE_URL)
  await page.getByText(/^CB_EMP$/i).first().waitFor({ timeout: 30000 })
}

// ── 화면 ──────────────────────────────────────────────────────────
const editor = page.locator('.cm-content')

async function setSql(sql) {
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
  await editor.focus()
  await page.keyboard.press('Control+A')
  await page.keyboard.insertText(sql)
  if (await page.locator('.cm-tooltip-autocomplete').count()) await page.keyboard.press('Escape')
}

/** 변화 칸이 SETTLE_MS 동안 계산 중이 아니면 읽는다(입력 직후의 옛 화면을 읽지 않도록 입력 전에 시계를 맞춘다). */
async function settle() {
  try {
    await page.waitForFunction(
      (ms) => {
        const r = document.querySelector('section[aria-label="변화"]')
        const now = performance.now()
        // 계산 중이거나, 표가 나타나거나 사라지는 중(투명도가 1이 아님)이면 아직이다. 사라지는 표는 잠시 DOM에 남는다.
        const moving = r && [...r.querySelectorAll('.live-table')].some((t) => getComputedStyle(t).opacity !== '1')
        if (!r || r.getAttribute('aria-busy') !== 'false' || moving) {
          window.__sqlpBusyAt = now
          return false
        }
        return now - (window.__sqlpBusyAt ?? 0) >= ms
      },
      SETTLE_MS,
      { polling: 50, timeout: 25000 },
    )
  } catch {
    return { timeout: true }
  }
  return page.evaluate(() => {
    const r = document.querySelector('section[aria-label="변화"]')
    const cells = (tr) => [...tr.querySelectorAll('td')].map((td) => td.getAttribute('title') ?? td.innerText)
    return {
      text: r.innerText,
      hints: [...r.querySelectorAll('.live-hint')].map((e) => e.innerText),
      tables: r.querySelectorAll('table').length,
      finals: [...r.querySelectorAll('[data-final-result]')].map((el) => ({
        label: el.querySelector('table')?.getAttribute('aria-label') ?? '',
        caption: el.querySelector('.live-table-name')?.innerText ?? '',
        columns: [...el.querySelectorAll('thead th')].map((th) => th.innerText),
        rows: [...el.querySelectorAll('tbody tr:not(.skeleton)')].map(cells),
      })),
    }
  })
}

// ── 판정 ──────────────────────────────────────────────────────────
// 변화 칸이 오류를 보여 줄 때 쓰는 말(경고 "WHERE가 없어 모든 행…"은 오류가 아니다)
const ERROR_RE = /오류: |오류가 났습니다|오류를 냅니다|오류가 납니다|실행할 수 없습니다|확인할 수 없습니다|테이블 목록에 없는 이름|가져오지 못했습니다/
const fmt = (n) => n.toLocaleString('ko-KR')
const firstLine = (text) => text.split('\n').find((l) => ERROR_RE.test(l))?.trim() ?? ''
/** 진단용: 변화 칸 글자 앞부분 */
const brief = (snap) => snap.text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 6).join(' / ').slice(0, 220)

function judge(c, snap, truth) {
  const problems = []
  if (snap.timeout) return ['settle-timeout: 25초 안에 변화 칸이 계산을 마치지 않음']
  if (!truth.ok) {
    if (!ERROR_RE.test(snap.text)) problems.push(`missed-error: DB는 거절(${truth.error.split('\n')[0].slice(0, 160)}) · 변화 칸: ${snap.hints[0] ?? snap.text.split('\n').slice(0, 2).join(' / ').slice(0, 160)}`)
    return problems
  }
  if (snap.hints.length) problems.push(`hint: ${snap.hints[0]} · 변화 칸: ${brief(snap)}`)
  if (ERROR_RE.test(snap.text)) problems.push(`canvas-error: ${firstLine(snap.text).slice(0, 240)}`)
  if (c.kind === 'dml') {
    const n = truth.updateCount
    // MERGE·INSERT ALL은 부분마다 센다(짝이 맞는 1행은 바뀌고, 짝이 없는 1행은 새로 들어갑니다): 그 합도 본다
    const parts = [...snap.text.matchAll(/([\d,]+)행(?:은|이)/g)].map((m) => Number(m[1].replace(/,/g, '')))
    // INSERT ALL: "… 넣습니다 — CB_DEPT 1행, CB_DEPT 1행." 표마다 들어가는 수의 합
    const perTable = [...snap.text.matchAll(/—([^.\n]*)/g)].map((m) => [...m[1].matchAll(/([\d,]+)행/g)].reduce((a, x) => a + Number(x[1].replace(/,/g, '')), 0))
    const ok = n === 0
      ? /바뀌는 것이 없습니다|0행/.test(snap.text)
      : snap.text.includes(`${fmt(n)}행`) || parts.reduce((a, b) => a + b, 0) === n || perTable.includes(n)
    if (!ok) problems.push(`dml-count: DB ${n}행 · 변화 칸: ${snap.text.split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 200)}`)
    return problems
  }
  const final = snap.finals[0]
  if (c.nondet) return final || problems.length ? problems : [...problems, `no-final-result: 표 ${snap.tables}개 · ${brief(snap)}`]
  if (!final) {
    if (!problems.length) problems.push(`no-final-result: 표 ${snap.tables}개 · ${snap.text.split('\n').filter(Boolean).slice(0, 2).join(' / ').slice(0, 160)}`)
    return problems
  }
  const m = final.caption.match(/(?:전체 |· )([\d,]+)행/)
  const shownTotal = m ? Number(m[1].replace(/,/g, '')) : null
  if (shownTotal === null) problems.push(`caption: 행 수를 읽지 못함 "${final.caption}"`)
  else if (truth.total >= 0 && shownTotal !== truth.total) {
    problems.push(`total: 변화 칸 ${shownTotal}행 · DB ${truth.total}행 · 표 ${snap.finals.map((f) => `"${f.caption.slice(0, 60)}"`).join(', ')}`)
  }
  if (final.rows.length > Math.max(truth.total, 0) || (truth.total > 0 && final.rows.length === 0)) {
    problems.push(`row-count: 보인 행 ${final.rows.length} · DB ${truth.total}행`)
  }
  if (c.exact && !truth.truncated) {
    const pool = truth.rows.map((r) => JSON.stringify(r))
    for (const row of final.rows) {
      const i = pool.indexOf(JSON.stringify(row))
      if (i < 0) {
        problems.push(`row: 변화 칸의 행 ${JSON.stringify(row)}이 DB 결과에 없음 (DB 앞 행 ${JSON.stringify(truth.rows.slice(0, 3))})`)
        break
      }
      pool.splice(i, 1)
    }
  }
  // ORDER BY가 순서를 하나로 정하면, 변화 칸의 행은 결과 칸(DB)의 앞 행과 같은 순서여야 한다
  if (c.ordered && !problems.length) {
    const at = final.rows.findIndex((row, i) => JSON.stringify(row) !== JSON.stringify(truth.rows[i]))
    if (at >= 0) problems.push(`order: ${at + 1}번째 행이 다름 · 변화 칸 ${JSON.stringify(final.rows[at])} · DB ${JSON.stringify(truth.rows[at])}`)
  }
  return problems
}

// ── 실행 ──────────────────────────────────────────────────────────
const started = Date.now()
await setup()
const cases = allCases(ENGINE).filter((c, i) => i % shardCount === shardIndex && (!FILTER || FILTER.test(c.id)))
console.log(`${ENGINE}: ${cases.length}개 문장 (shard ${shardIndex}/${shardCount})`)
const results = []
let n = 0
for (const c of cases) {
  await page.evaluate(() => (window.__sqlpBusyAt = performance.now()))
  await setSql(c.sql)
  const snap = await settle()
  const truth = await truthOf(c)
  const problems = judge(c, snap, truth)
  results.push({ id: c.id, sql: c.sql, dbOk: truth.ok, dbError: truth.ok ? null : truth.error, problems })
  if (++n % 100 === 0) console.log(`  ${n}/${cases.length} (${Math.round((Date.now() - started) / 1000)}초, 문제 ${results.filter((r) => r.problems.length).length})`)
}

// ── 보고 ──────────────────────────────────────────────────────────
const bad = results.filter((r) => r.problems.length)
const accepted = results.filter((r) => r.dbOk).length
const groups = new Map()
for (const r of bad) {
  for (const p of r.problems) {
    // 같은 종류의 문제끼리: 숫자·따옴표 안 글자를 지워 묶는다
    const sig = p.replace(/"[^"]*"|'[^']*'|\d+/g, '#').slice(0, 90)
    if (!groups.has(sig)) groups.set(sig, [])
    groups.get(sig).push(r)
  }
}
const lines = [
  `# SQL 조합 테스트 — ${ENGINE}${shardCount > 1 ? ` (shard ${shardIndex}/${shardCount})` : ''}`,
  '',
  `문장 ${results.length}개 · DB가 받아들인 것 ${accepted}개 · 거절한 것 ${results.length - accepted}개 · 문제 있는 문장 ${bad.length}개 · ${Math.round((Date.now() - started) / 1000)}초`,
  pageErrors.length ? `화면 오류 ${pageErrors.length}개: ${pageErrors.slice(0, 3).join(' | ')}` : '화면 오류 없음',
  '',
]
for (const [sig, rs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
  lines.push(`## ${rs.length}개 — ${sig}`)
  for (const r of rs.slice(0, 4)) {
    lines.push(`- ${r.id}`, `  SQL: ${r.sql.replace(/\n/g, ' ')}`, `  ${r.problems.join('\n  ')}`)
  }
  lines.push('')
}
lines.push('## 문제 있는 문장 전체', ...bad.map((r) => `- ${r.id} :: ${r.problems.map((p) => p.slice(0, 200)).join(' || ')}`))
const report = lines.join('\n')
const name = `${ENGINE}${shardCount > 1 ? `-${shardIndex}` : ''}`
writeFileSync(`${REPORT_DIR}/${name}.md`, report)
writeFileSync(`${REPORT_DIR}/${name}.json`, JSON.stringify(results, null, 1))
console.log(report)
await browser.close()
process.exit(bad.length || pageErrors.length ? 1 : 0)
